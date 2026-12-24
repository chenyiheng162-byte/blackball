// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";
import {InternalLeanIMT, LeanIMTData} from "@zk-kit/lean-imt.sol/InternalLeanIMT.sol";
import {Initializable} from "solady/src/utils/Initializable.sol";
import {ReentrancyGuard} from "solady/src/utils/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/src/utils/SafeTransferLib.sol";

interface IERC20Supply {
    function totalSupply() external view returns (uint256);
}

/// @title BlackballVault
/// @notice Holds the trading tax a token's creator earns. To take any of it out, the creator asks in public and waits.
///         Holders who locked tokens for a seat can each drop one black ball against an ask, with a zero-knowledge
///         proof that says "I have a seat" and not which one. Enough black balls and the money stays where it is.
/// @dev The launchpad adapters in `flap/` and `openfour/` add only initialization and self-description.
///      Black balls are counted against a fixed number, never against a share of the seats, so a creator who fills
///      the table with friendly seats gains nothing.
abstract contract BlackballVault is Initializable, ReentrancyGuard {
    using InternalLeanIMT for LeanIMTData;

    struct Terms {
        /// The only address that may ask, and the only one that is ever paid.
        address payee;
        /// Tokens locked for one seat, in base units.
        uint256 seatSize;
        /// Black balls that block an ask.
        uint32 ballsToBlock;
        /// Seconds between an ask and its ballot. Seats taken in this time count.
        uint32 notice;
        /// Seconds the ballot stays open.
        uint32 ballot;
        /// Paid from the vault to whoever posts a counted black ball, so a voter's own wallet need not pay gas.
        uint96 ballTip;
    }

    struct Seat {
        /// Who may take the tokens back.
        address holder;
        /// The holder's Semaphore identity commitment.
        uint256 commitment;
    }

    enum Stage {
        None,
        Notice,
        Ballot,
        Passed,
        Blocked,
        Paid
    }

    struct Ask {
        uint256 amount;
        uint64 ballotOpens;
        uint64 ballotCloses;
        uint32 balls;
        /// Seats that could vote, and seats ever handed out, when the ballot opened.
        uint32 seats;
        uint32 size;
        bool frozen;
        bool blocked;
        bool paid;
        uint256 root;
    }

    /// @notice Every proof uses this tree depth, so a proof never hints at how full the table was.
    uint256 public constant TREE_DEPTH = 20;
    /// @notice The seats needed to block an ask may cost at most this share of the supply.
    uint256 public constant MAX_BLOCK_BPS = 500;
    /// @notice Most black balls a vault may demand. Without this, terms with dust-sized seats and a million balls would
    ///         pass the cost check and still never be blocked.
    uint256 public constant MAX_BALLS = 20;
    uint256 public constant MAX_WAIT = 30 days;
    /// @dev The one thing a ball can say. Semaphore signs a message; ours is constant.
    uint256 public constant BLACK = 1;

    ISemaphoreVerifier public immutable verifier;
    /// @notice Shortest notice and ballot that this deployment accepts.
    uint32 public immutable minWait;

    address public seatToken;
    /// @notice What the tax arrives in. Zero is the native coin.
    address public asset;
    Terms internal _terms;

    LeanIMTData internal _table;
    mapping(uint256 index => Seat) internal _seats;
    uint32 public seatsTaken;

    uint256 public askCount;
    mapping(uint256 id => Ask) internal _asks;
    mapping(uint256 id => mapping(uint256 nullifier => bool)) public ballUsed;
    /// @notice Goes up with each blocked ask and down by one with each paid one. Each step doubles the wait after a
    ///         block. A paid ask does not clear it, or asking for one wei would.
    uint32 public strikes;
    uint64 public nextAskAt;

    event SeatTaken(uint256 indexed index, address indexed holder, uint256 commitment);
    event SeatLeft(uint256 indexed index, address indexed holder);
    event Asked(uint256 indexed id, uint256 amount, uint64 ballotOpens, uint64 ballotCloses, string reason);
    event TableFrozen(uint256 indexed id, uint256 root, uint32 seats);
    event Blackballed(uint256 indexed id, uint32 balls, uint256 nullifier);
    event AskBlocked(uint256 indexed id, uint32 strikes, uint64 nextAskAt);
    event AskPaid(uint256 indexed id, uint256 amount);

    error BadTerms();
    error NotPayee();
    error AskRunning();
    error TooSoon(uint256 nextAskAt);
    error NotEnough(uint256 available, uint256 needed);
    error BlockTooExpensive(uint256 needed, uint256 most);
    error BallotRunning();
    error WrongStage(Stage stage);
    error NotYourSeat();
    error ShortTransfer();
    error TableFull();
    error AlreadyDropped();
    error BadProof();

    constructor(ISemaphoreVerifier verifier_, uint32 minWait_) {
        verifier = verifier_;
        minWait = minWait_;
        _disableInitializers();
    }

    /// @dev Must not call `token_`: Flap creates the vault before the token has code.
    function _open(address token_, address asset_, Terms memory t) internal {
        if (
            token_ == address(0) || token_ == asset_ || t.payee == address(0) || t.payee == address(this)
                || t.seatSize == 0 || t.ballsToBlock == 0 || t.ballsToBlock > MAX_BALLS || t.notice < minWait
                || t.ballot < minWait || t.notice > MAX_WAIT || t.ballot > MAX_WAIT
        ) revert BadTerms();
        seatToken = token_;
        asset = asset_;
        _terms = t;
    }

    // ─── Seats ──────────────────────────────────────────────────────────────

    /// @notice Lock one seat's worth of tokens. Taking a seat is public; what it does later is not.
    /// @param commitment A Semaphore identity commitment. Its secret never leaves the holder.
    function takeSeat(uint256 commitment) external nonReentrant returns (uint256 index) {
        _freezeIfDue();
        index = _table.size;
        if (index >= 1 << TREE_DEPTH) revert TableFull();
        _table._insert(commitment);
        _seats[index] = Seat(msg.sender, commitment);
        ++seatsTaken;
        address token_ = seatToken;
        uint256 size = _terms.seatSize;
        uint256 before = SafeTransferLib.balanceOf(token_, address(this));
        SafeTransferLib.safeTransferFrom(token_, msg.sender, address(this), size);
        if (SafeTransferLib.balanceOf(token_, address(this)) - before != size) revert ShortTransfer();
        emit SeatTaken(index, msg.sender, commitment);
    }

    /// @notice Empty a seat and take its tokens back. Closed only while a ballot is open, so that nobody can vote with
    ///         tokens borrowed for one block.
    /// @param siblings The seat's Merkle path, which anyone can rebuild from {table}.
    function leaveSeat(uint256 index, uint256[] calldata siblings) external nonReentrant {
        if (stage() == Stage.Ballot) revert BallotRunning();
        _freezeIfDue();
        Seat memory seat = _seats[index];
        if (seat.holder != msg.sender) revert NotYourSeat();
        _table._remove(seat.commitment, siblings);
        delete _seats[index];
        --seatsTaken;
        SafeTransferLib.safeTransfer(seatToken, msg.sender, _terms.seatSize);
        emit SeatLeft(index, msg.sender);
    }

    // ─── Asking ─────────────────────────────────────────────────────────────

    /// @notice Ask to take `amount` of the tax out. One ask at a time.
    function ask(uint256 amount, string calldata reason) external nonReentrant returns (uint256 id) {
        if (!_mayAsk(msg.sender)) revert NotPayee();
        Stage s = stage();
        if (s == Stage.Notice || s == Stage.Ballot || s == Stage.Passed) revert AskRunning();
        if (block.timestamp < nextAskAt) revert TooSoon(nextAskAt);
        Terms memory t = _terms;
        uint256 needed = amount + uint256(t.ballTip) * t.ballsToBlock;
        uint256 available = pot();
        if (amount == 0 || needed > available) revert NotEnough(available, needed);
        // Checked here because the supply is unknown when the vault is created. Terms that price holders out of a
        // veto only lock the creator out.
        uint256 blockCost = t.seatSize * t.ballsToBlock;
        uint256 most = IERC20Supply(seatToken).totalSupply() * MAX_BLOCK_BPS / 10_000;
        if (blockCost > most) revert BlockTooExpensive(blockCost, most);

        id = ++askCount;
        Ask storage a = _asks[id];
        a.amount = amount;
        a.ballotOpens = uint64(block.timestamp + t.notice);
        a.ballotCloses = a.ballotOpens + t.ballot;
        emit Asked(id, amount, a.ballotOpens, a.ballotCloses, reason);
    }

    /// @notice Pay an ask that got through its ballot. Anyone may call; the money can only go to the payee.
    function pay() external nonReentrant {
        Stage s = stage();
        if (s != Stage.Passed) revert WrongStage(s);
        uint256 id = askCount;
        Ask storage a = _asks[id];
        a.paid = true;
        if (strikes != 0) --strikes;
        _send(_terms.payee, a.amount);
        emit AskPaid(id, a.amount);
    }

    // ─── Black balls ────────────────────────────────────────────────────────

    /// @notice Drop a black ball against the current ask. Anyone may post it for the voter and collects the tip.
    /// @param nullifier Unique per seat and ask, and unlinkable to the seat. It stops a second ball.
    /// @param proof A Semaphore v4 proof for `BLACK` with `scope(id)`.
    function blackball(uint256 nullifier, uint256[8] calldata proof) external nonReentrant {
        Stage s = stage();
        if (s != Stage.Ballot) revert WrongStage(s);
        _freezeIfDue();
        uint256 id = askCount;
        Ask storage a = _asks[id];
        if (ballUsed[id][nullifier]) revert AlreadyDropped();
        if (
            !verifier.verifyProof(
                [proof[0], proof[1]],
                [[proof[2], proof[3]], [proof[4], proof[5]]],
                [proof[6], proof[7]],
                [a.root, nullifier, _hash(BLACK), _hash(scope(id))],
                TREE_DEPTH
            )
        ) revert BadProof();
        ballUsed[id][nullifier] = true;
        uint32 balls = ++a.balls;
        emit Blackballed(id, balls, nullifier);

        Terms storage t = _terms;
        if (balls == t.ballsToBlock) {
            a.blocked = true;
            uint32 row = ++strikes;
            uint256 wait = (uint256(t.notice) + t.ballot) << (row > 6 ? 5 : row - 1);
            nextAskAt = uint64(block.timestamp + wait);
            emit AskBlocked(id, row, nextAskAt);
        }
        if (t.ballTip != 0) _send(msg.sender, t.ballTip);
    }

    /// @notice What a proof for ask `id` must be scoped to. Differs per chain, vault and ask.
    function scope(uint256 id) public view returns (uint256) {
        return uint256(keccak256(abi.encode("blackball.v1", block.chainid, address(this), id)));
    }

    // ─── Views ──────────────────────────────────────────────────────────────

    function terms() external view returns (Terms memory) {
        return _terms;
    }

    /// @notice Tax held right now.
    function pot() public view returns (uint256) {
        address a = asset;
        return a == address(0) ? address(this).balance : SafeTransferLib.balanceOf(a, address(this));
    }

    /// @notice Where the latest ask stands.
    function stage() public view returns (Stage) {
        uint256 id = askCount;
        if (id == 0) return Stage.None;
        Ask storage a = _asks[id];
        if (a.paid) return Stage.Paid;
        if (a.blocked) return Stage.Blocked;
        if (block.timestamp < a.ballotOpens) return Stage.Notice;
        return block.timestamp < a.ballotCloses ? Stage.Ballot : Stage.Passed;
    }

    function getAsk(uint256 id) external view returns (Ask memory) {
        return _asks[id];
    }

    function tableRoot() external view returns (uint256) {
        return _table.size == 0 ? 0 : _table._root();
    }

    /// @notice Seats ever handed out, emptied ones included.
    function tableSize() external view returns (uint256) {
        return _table.size;
    }

    /// @notice Seats `from` up to `to`, zeros where a seat was emptied. The first `size` of them are the leaves of the
    ///         tree, so a voter needs no event index: during a ballot nobody can leave, and later seats come after.
    function table(uint256 from, uint256 to) external view returns (Seat[] memory seats) {
        if (to > _table.size) to = _table.size;
        seats = new Seat[](to > from ? to - from : 0);
        for (uint256 i; i < seats.length; ++i) {
            seats[i] = _seats[from + i];
        }
    }

    // ─── Internal ───────────────────────────────────────────────────────────

    function _mayAsk(address who) internal view virtual returns (bool) {
        return who == _terms.payee;
    }

    /// @dev The first call that touches the table or the ballot after notice ends fixes who may vote.
    function _freezeIfDue() private {
        uint256 id = askCount;
        if (id == 0) return;
        Ask storage a = _asks[id];
        if (a.frozen || block.timestamp < a.ballotOpens) return;
        a.frozen = true;
        a.root = _table.size == 0 ? 0 : _table._root();
        a.seats = seatsTaken;
        a.size = uint32(_table.size);
        emit TableFrozen(id, a.root, a.seats);
    }

    function _send(address to, uint256 amount) private {
        if (asset == address(0)) SafeTransferLib.safeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(asset, to, amount);
    }

    /// @dev Semaphore's way of fitting a value into the proof's field.
    function _hash(uint256 value) private pure returns (uint256) {
        return uint256(keccak256(abi.encodePacked(value))) >> 8;
    }
}
