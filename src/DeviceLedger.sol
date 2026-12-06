// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Minimal read interface for a TAP-02 TapeOut processor contract.
interface ITapeOutProcessor {
    function circuitInfo(uint256 id) external view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount);
    function netlist(uint256 id) external view returns (bytes memory);
    function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory);
}

/// @title DeviceLedger
/// @notice Verifiable used-smartphone condition passport on X Layer (chain 196).
/// @dev Non-upgradeable, holds no funds, writes restricted to registered shops.
///      Every device grade and warranty flag is computed on-chain by calling the
///      published TapeOut grading circuit (`processor.eval(circuitId, packedInputs)`).
contract DeviceLedger {
    enum EventType {
        INSPECTION,
        REPAIR,
        RESALE
    }

    struct DeviceRecord {
        bool exists;
        uint8 grade; // 1 = A, 2 = B, 3 = C
        bool warranty;
        uint16 inputsMask; // 10-bit LSB-first checklist mask
        uint64 updatedAt;
        address lastShop;
        uint256 circuitId;
        bytes32 evidenceHash;
        string model;
    }

    struct DeviceEvent {
        EventType eventType;
        address shop;
        uint8 grade;
        bool warranty;
        uint16 inputsMask;
        uint64 timestamp;
        uint256 circuitId;
        bytes32 evidenceHash;
        string note;
    }

    uint256 public constant INPUT_BITS = 10;
    uint16 public constant INPUT_MASK_MAX = uint16((1 << INPUT_BITS) - 1); // 0x3FF
    uint256 public constant EVAL_GAS_CAP = 500_000;

    address public owner;
    address public immutable processor;
    uint256 public immutable circuitId;
    bytes32 public immutable expectedNetlistHash;

    mapping(address => bool) public registeredShops;
    mapping(address => string) public shopNames;
    mapping(bytes32 => DeviceRecord) private devices;
    mapping(bytes32 => DeviceEvent[]) private history;
    uint256 public totalDevices;
    uint256 public totalEvents;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ShopUpdated(address indexed shop, bool registered, string name);
    event PassportUpdated(
        bytes32 indexed deviceIdHash,
        EventType indexed eventType,
        address indexed shop,
        uint8 grade,
        bool warranty,
        uint16 inputsMask,
        bytes32 evidenceHash,
        uint256 circuitId,
        uint64 timestamp,
        string model,
        string note
    );

    error NotOwner();
    error NotRegisteredShop();
    error ZeroAddress();
    error InvalidDeviceHash();
    error InvalidInputMask(uint16 mask);
    error ModelRequired();
    error DeviceNotInitialized();
    error InvalidCircuitPin();
    error InvalidCircuitOutput();
    error NoteTooLong();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyShop() {
        if (!registeredShops[msg.sender]) revert NotRegisteredShop();
        _;
    }

    constructor(address _processor, uint256 _circuitId, bytes32 _expectedNetlistHash, address initialShop, string memory initialShopName) {
        if (_processor == address(0) || _processor.code.length == 0) revert InvalidCircuitPin();
        if (_circuitId == 0) revert InvalidCircuitPin();

        (uint32 nIn, uint32 nOut, uint32 nState,) = ITapeOutProcessor(_processor).circuitInfo(_circuitId);
        if (nIn != INPUT_BITS || nOut != 4 || nState != 0) revert InvalidCircuitPin();
        if (keccak256(ITapeOutProcessor(_processor).netlist(_circuitId)) != _expectedNetlistHash) {
            revert InvalidCircuitPin();
        }

        owner = msg.sender;
        processor = _processor;
        circuitId = _circuitId;
        expectedNetlistHash = _expectedNetlistHash;

        emit OwnershipTransferred(address(0), msg.sender);

        if (initialShop != address(0)) {
            registeredShops[initialShop] = true;
            shopNames[initialShop] = initialShopName;
            emit ShopUpdated(initialShop, true, initialShopName);
        }
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    function setShop(address shop, bool registered, string calldata name) external onlyOwner {
        if (shop == address(0)) revert ZeroAddress();
        registeredShops[shop] = registered;
        if (registered) {
            shopNames[shop] = name;
        }
        emit ShopUpdated(shop, registered, name);
    }

    /// @notice Record an inspection, repair, or resale event. Computes grade and warranty on-chain
    ///         via the pinned TapeOut circuit.
    function recordEvent(
        bytes32 deviceIdHash,
        EventType eventType,
        string calldata model,
        uint16 inputsMask,
        bytes32 evidenceHash,
        string calldata note
    ) external onlyShop returns (uint8 grade, bool warranty) {
        if (deviceIdHash == bytes32(0)) revert InvalidDeviceHash();
        if ((inputsMask & ~INPUT_MASK_MAX) != 0) revert InvalidInputMask(inputsMask);
        if (bytes(note).length > 512) revert NoteTooLong();

        DeviceRecord storage rec = devices[deviceIdHash];
        if (!rec.exists) {
            if (bytes(model).length == 0) revert ModelRequired();
            rec.exists = true;
            rec.model = model;
            totalDevices += 1;
        } else if (bytes(model).length > 0 && eventType == EventType.INSPECTION) {
            // Allow updating display model string on a fresh inspection if provided
            rec.model = model;
        }

        (grade, warranty) = evaluateCircuit(inputsMask);

        rec.grade = grade;
        rec.warranty = warranty;
        rec.inputsMask = inputsMask;
        rec.updatedAt = uint64(block.timestamp);
        rec.lastShop = msg.sender;
        rec.circuitId = circuitId;
        rec.evidenceHash = evidenceHash;

        history[deviceIdHash].push(
            DeviceEvent({
                eventType: eventType,
                shop: msg.sender,
                grade: grade,
                warranty: warranty,
                inputsMask: inputsMask,
                timestamp: uint64(block.timestamp),
                circuitId: circuitId,
                evidenceHash: evidenceHash,
                note: note
            })
        );
        totalEvents += 1;

        _emitPassportUpdated(deviceIdHash, eventType, grade, warranty, inputsMask, evidenceHash, rec.model, note);
    }

    function _emitPassportUpdated(
        bytes32 deviceIdHash,
        EventType eventType,
        uint8 grade,
        bool warranty,
        uint16 inputsMask,
        bytes32 evidenceHash,
        string memory model,
        string calldata note
    ) internal {
        emit PassportUpdated(
            deviceIdHash,
            eventType,
            msg.sender,
            grade,
            warranty,
            inputsMask,
            evidenceHash,
            circuitId,
            uint64(block.timestamp),
            model,
            note
        );
    }

    /// @notice Calls the pinned TapeOut processor on-chain and validates the packed 4-bit output.
    function evaluateCircuit(uint16 inputsMask) public view returns (uint8 grade, bool warranty) {
        if ((inputsMask & ~INPUT_MASK_MAX) != 0) revert InvalidInputMask(inputsMask);

        bytes memory packed = new bytes(2);
        packed[0] = bytes1(uint8(inputsMask & 0xff));
        packed[1] = bytes1(uint8((inputsMask >> 8) & 0xff));

        bytes memory out = ITapeOutProcessor(processor).eval{gas: EVAL_GAS_CAP}(circuitId, packed);
        if (out.length != 1) revert InvalidCircuitOutput();

        uint8 b = uint8(out[0]);
        if ((b & 0xF0) != 0) revert InvalidCircuitOutput();

        bool gA = (b & 1) != 0;
        bool gB = (b & 2) != 0;
        bool gC = (b & 4) != 0;
        warranty = (b & 8) != 0;

        uint8 sum = (gA ? 1 : 0) + (gB ? 1 : 0) + (gC ? 1 : 0);
        if (sum != 1 || warranty != !gC) revert InvalidCircuitOutput();

        grade = gA ? 1 : (gB ? 2 : 3);
    }

    /// @notice Verifies that the pinned circuit's metadata and netlist still match deployment pins.
    function verifyCircuitPin() external view returns (bool) {
        (uint32 nIn, uint32 nOut, uint32 nState,) = ITapeOutProcessor(processor).circuitInfo(circuitId);
        if (nIn != INPUT_BITS || nOut != 4 || nState != 0) return false;
        return keccak256(ITapeOutProcessor(processor).netlist(circuitId)) == expectedNetlistHash;
    }

    function getDevice(bytes32 deviceIdHash) external view returns (DeviceRecord memory) {
        return devices[deviceIdHash];
    }

    function getEventCount(bytes32 deviceIdHash) external view returns (uint256) {
        return history[deviceIdHash].length;
    }

    function getEvent(bytes32 deviceIdHash, uint256 index) external view returns (DeviceEvent memory) {
        if (!devices[deviceIdHash].exists) revert DeviceNotInitialized();
        return history[deviceIdHash][index];
    }

    function getHistory(bytes32 deviceIdHash) external view returns (DeviceEvent[] memory) {
        return history[deviceIdHash];
    }
}
