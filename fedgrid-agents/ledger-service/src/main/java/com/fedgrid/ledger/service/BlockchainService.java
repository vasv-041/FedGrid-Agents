package com.fedgrid.ledger.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fedgrid.ledger.model.Block;
import com.fedgrid.ledger.model.BlockType;
import com.fedgrid.ledger.model.ChainResponse;
import com.fedgrid.ledger.model.CreateBlockRequest;
import com.fedgrid.ledger.model.VerificationResponse;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Core blockchain ledger service providing Proof-of-Authority validation,
 * SHA-256 hash chaining, JSON file persistence, verification, and demo tampering.
 */
@Service
public class BlockchainService {

    public static final String GENESIS_PREVIOUS_HASH =
            "0000000000000000000000000000000000000000000000000000000000000000";

    private final Path storagePath;
    private final Set<String> authorizedValidators;
    private final ObjectMapper objectMapper;
    private final List<Block> chain = new ArrayList<>();

    public BlockchainService(
            @Value("${ledger.storage.path:./data/ledger-chain.json}") String storagePathStr,
            @Value("${ledger.validators:validator_grid_coordinator,validator_fl_aggregator,validator_audit_node,GENESIS_AUTHORITY}")
                    String validatorsCsv
    ) {
        this.storagePath = Path.of(storagePathStr);
        this.authorizedValidators = parseValidators(validatorsCsv);
        this.objectMapper = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);
    }

    private Set<String> parseValidators(String csv) {
        Set<String> result = new LinkedHashSet<>();
        Arrays.stream(csv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .forEach(result::add);
        result.add("GENESIS_AUTHORITY");
        return Collections.unmodifiableSet(result);
    }

    @PostConstruct
    public synchronized void initChain() {
        if (Files.exists(storagePath)) {
            try {
                byte[] bytes = Files.readAllBytes(storagePath);
                if (bytes.length > 0) {
                    List<Block> loaded = objectMapper.readValue(bytes, new TypeReference<>() {});
                    if (!loaded.isEmpty()) {
                        chain.clear();
                        chain.addAll(loaded);
                        return;
                    }
                }
            } catch (IOException ex) {
                throw new IllegalStateException("Failed to load persisted ledger chain from " + storagePath, ex);
            }
        }
        createGenesisChain();
    }

    public synchronized void createGenesisChain() {
        chain.clear();
        Map<String, Object> genesisPayload = new LinkedHashMap<>();
        genesisPayload.put("network", "FedGrid Agents PoA Ledger");
        genesisPayload.put("version", "1.0.0");
        genesisPayload.put("message", "Genesis block initializing tamper-evident energy & FL audit trail");

        Block genesis = new Block(
                0,
                Instant.now().toString(),
                BlockType.GENESIS,
                genesisPayload,
                GENESIS_PREVIOUS_HASH,
                "",
                "GENESIS_AUTHORITY"
        );
        genesis.setHash(HashUtil.computeBlockHash(genesis));
        chain.add(genesis);
        persistChain();
    }

    public synchronized Block appendBlock(CreateBlockRequest request) {
        if (!authorizedValidators.contains(request.getValidatorId())) {
            throw new UnauthorizedValidatorException(
                    "Validator '" + request.getValidatorId() + "' is not in the Proof-of-Authority allowlist."
            );
        }
        if (request.getType() == BlockType.GENESIS) {
            throw new IllegalArgumentException("Cannot manually append a GENESIS block.");
        }
        if (request.getType() == BlockType.MODEL_UPDATE) {
            Map<String, Object> payload = request.getPayload();
            if (payload.containsKey("raw_data") || payload.containsKey("kwh_rows")) {
                throw new IllegalArgumentException(
                        "MODEL_UPDATE blocks must store model-update hashes, never raw consumption data."
                );
            }
            if (!payload.containsKey("model_hash")) {
                throw new IllegalArgumentException("MODEL_UPDATE blocks must include 'model_hash'.");
            }
        }

        Block previous = chain.get(chain.size() - 1);
        Block nextBlock = new Block(
                chain.size(),
                Instant.now().toString(),
                request.getType(),
                new LinkedHashMap<>(request.getPayload()),
                previous.getHash(),
                "",
                request.getValidatorId()
        );
        nextBlock.setHash(HashUtil.computeBlockHash(nextBlock));
        chain.add(nextBlock);
        persistChain();
        return nextBlock;
    }

    public synchronized ChainResponse getChain() {
        return new ChainResponse(
                chain.size(),
                new ArrayList<>(authorizedValidators),
                new ArrayList<>(chain)
        );
    }

    public synchronized Block getBlockByIndex(int index) {
        if (index < 0 || index >= chain.size()) {
            return null;
        }
        return chain.get(index);
    }

    public synchronized VerificationResponse verifyChain() {
        if (chain.isEmpty()) {
            return new VerificationResponse(false, 0, 0, List.of(0), "Ledger chain is empty.");
        }

        List<Integer> invalidIndices = new ArrayList<>();
        String firstReason = null;

        for (int i = 0; i < chain.size(); i++) {
            Block current = chain.get(i);
            String blockReason = null;

            if (current.getIndex() != i) {
                blockReason = "Block at position " + i + " has mismatched index " + current.getIndex() + ".";
            } else if (!authorizedValidators.contains(current.getValidatorId())) {
                blockReason = "Block #" + i + " references unauthorized PoA validator '" + current.getValidatorId() + "'.";
            } else if (i == 0 && !GENESIS_PREVIOUS_HASH.equals(current.getPreviousHash())) {
                blockReason = "Genesis block previous_hash does not match zero sentinel.";
            } else if (i > 0 && !chain.get(i - 1).getHash().equals(current.getPreviousHash())) {
                blockReason = "Block #" + i + " previous_hash link broken relative to block #" + (i - 1) + ".";
            } else {
                String expectedHash = HashUtil.computeBlockHash(current);
                if (!expectedHash.equals(current.getHash())) {
                    blockReason = "Block #" + i + " SHA-256 hash mismatch (payload or header tampered).";
                }
            }

            if (blockReason != null) {
                invalidIndices.add(i);
                if (firstReason == null) {
                    firstReason = blockReason;
                }
            }
        }

        if (invalidIndices.isEmpty()) {
            return new VerificationResponse(
                    true,
                    chain.size(),
                    null,
                    List.of(),
                    "All " + chain.size() + " block(s) passed SHA-256 linkage and PoA validator verification."
            );
        }

        return new VerificationResponse(
                false,
                chain.size(),
                invalidIndices.get(0),
                invalidIndices,
                firstReason
        );
    }

    /**
     * Demo-only corruption method: mutates a block's payload without recomputing its hash
     * so chain verification visibly detects tampering.
     */
    public synchronized Block tamperBlock(int index) {
        if (index < 0 || index >= chain.size()) {
            return null;
        }
        Block target = chain.get(index);
        Map<String, Object> mutatedPayload = new LinkedHashMap<>(target.getPayload());
        mutatedPayload.put("_tampered", true);
        mutatedPayload.put("tamper_note", "CORRUPTED_BY_DEMO_ADMIN");
        if (mutatedPayload.containsKey("total_allocated_kwh")) {
            mutatedPayload.put("total_allocated_kwh", 99999.99);
        } else if (mutatedPayload.containsKey("global_mae")) {
            mutatedPayload.put("global_mae", 0.001);
        }
        target.setPayload(mutatedPayload);
        persistChain();
        return target;
    }

    public List<String> getAuthorizedValidators() {
        return new ArrayList<>(authorizedValidators);
    }

    private void persistChain() {
        try {
            Path parent = storagePath.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            objectMapper.writeValue(storagePath.toFile(), chain);
        } catch (IOException ex) {
            throw new IllegalStateException("Failed to persist ledger chain to " + storagePath, ex);
        }
    }

    /**
     * Exception thrown when a block is submitted by an unauthorized PoA validator.
     */
    public static class UnauthorizedValidatorException extends RuntimeException {
        public UnauthorizedValidatorException(String message) {
            super(message);
        }
    }
}
