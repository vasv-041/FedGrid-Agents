package com.fedgrid.ledger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fedgrid.ledger.model.Block;
import com.fedgrid.ledger.model.BlockType;
import com.fedgrid.ledger.model.CreateBlockRequest;
import com.fedgrid.ledger.model.VerificationResponse;
import com.fedgrid.ledger.service.BlockchainService;
import com.fedgrid.ledger.service.BlockchainService.UnauthorizedValidatorException;
import com.fedgrid.ledger.service.HashUtil;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Unit tests for SHA-256 hashing, PoA validation, persistence, and tampering detection.
 */
class LedgerServiceTests {

    @TempDir
    Path tempDir;

    private BlockchainService createService(Path storageFile) {
        BlockchainService service = new BlockchainService(
                storageFile.toString(),
                "validator_grid_coordinator,validator_fl_aggregator,validator_audit_node"
        );
        service.initChain();
        return service;
    }

    @Test
    void genesisBlockCreatedAndVerifiesCleanly() {
        Path file = tempDir.resolve("chain.json");
        BlockchainService service = createService(file);

        assertEquals(1, service.getChain().getLength());
        Block genesis = service.getBlockByIndex(0);
        assertNotNull(genesis);
        assertEquals(BlockType.GENESIS, genesis.getType());
        assertEquals(BlockchainService.GENESIS_PREVIOUS_HASH, genesis.getPreviousHash());
        assertEquals(HashUtil.computeBlockHash(genesis), genesis.getHash());

        VerificationResponse verify = service.verifyChain();
        assertTrue(verify.isValid());
        assertNull(verify.getFirstInvalidIndex());
    }

    @Test
    void appendBlocksLinksHashesAndPersistsAcrossReload() {
        Path file = tempDir.resolve("chain.json");
        BlockchainService service = createService(file);

        Block modelBlock = service.appendBlock(new CreateBlockRequest(
                BlockType.MODEL_UPDATE,
                Map.of("round_number", 1, "model_hash", "abc123def456", "global_mae", 7.82),
                "validator_fl_aggregator"
        ));
        assertEquals(1, modelBlock.getIndex());
        assertEquals(service.getBlockByIndex(0).getHash(), modelBlock.getPreviousHash());

        Block negBlock = service.appendBlock(new CreateBlockRequest(
                BlockType.NEGOTIATION_DECISION,
                Map.of("negotiation_id", "neg_01", "total_allocated_kwh", 420.5),
                "validator_grid_coordinator"
        ));
        assertEquals(2, negBlock.getIndex());
        assertEquals(modelBlock.getHash(), negBlock.getPreviousHash());

        // Reload from disk and verify full chain integrity
        BlockchainService reloaded = createService(file);
        assertEquals(3, reloaded.getChain().getLength());
        VerificationResponse verify = reloaded.verifyChain();
        assertTrue(verify.isValid());
        assertEquals(3, verify.getTotalBlocks());
    }

    @Test
    void unauthorizedValidatorRejectedByProofOfAuthority() {
        Path file = tempDir.resolve("chain.json");
        BlockchainService service = createService(file);

        assertThrows(UnauthorizedValidatorException.class, () ->
                service.appendBlock(new CreateBlockRequest(
                        BlockType.ENERGY_TRANSACTION,
                        Map.of("from_node", "apt_north_01", "kwh", 15.0),
                        "rogue_unknown_node"
                ))
        );
    }

    @Test
    void modelUpdateWithRawDataIsRejected() {
        Path file = tempDir.resolve("chain.json");
        BlockchainService service = createService(file);

        assertThrows(IllegalArgumentException.class, () ->
                service.appendBlock(new CreateBlockRequest(
                        BlockType.MODEL_UPDATE,
                        Map.of("model_hash", "deadbeef", "raw_data", "forbidden"),
                        "validator_fl_aggregator"
                ))
        );
    }

    @Test
    void tamperingBlockMakesVerificationVisiblyFail() {
        Path file = tempDir.resolve("chain.json");
        BlockchainService service = createService(file);

        service.appendBlock(new CreateBlockRequest(
                BlockType.MODEL_UPDATE,
                Map.of("round_number", 1, "model_hash", "hash_round_1", "global_mae", 8.1),
                "validator_fl_aggregator"
        ));
        service.appendBlock(new CreateBlockRequest(
                BlockType.NEGOTIATION_DECISION,
                Map.of("negotiation_id", "neg_99", "total_allocated_kwh", 310.0),
                "validator_grid_coordinator"
        ));

        assertTrue(service.verifyChain().isValid());

        // Corrupt block #1 without updating its stored SHA-256 hash
        Block tampered = service.tamperBlock(1);
        assertNotNull(tampered);

        VerificationResponse failed = service.verifyChain();
        assertFalse(failed.isValid());
        assertEquals(1, failed.getFirstInvalidIndex());
        assertTrue(failed.getInvalidIndices().contains(1));
    }
}
