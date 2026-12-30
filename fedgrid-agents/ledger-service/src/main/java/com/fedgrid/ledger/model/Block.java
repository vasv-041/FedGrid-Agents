package com.fedgrid.ledger.model;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.Map;

/**
 * Immutable hash-chained block stored on the FedGrid PoA ledger.
 */
public class Block {

    @JsonProperty("index")
    private int index;

    @JsonProperty("timestamp")
    private String timestamp;

    @JsonProperty("type")
    private BlockType type;

    @JsonProperty("payload")
    private Map<String, Object> payload;

    @JsonProperty("previous_hash")
    private String previousHash;

    @JsonProperty("hash")
    private String hash;

    @JsonProperty("validator_id")
    private String validatorId;

    public Block() {
    }

    public Block(
            int index,
            String timestamp,
            BlockType type,
            Map<String, Object> payload,
            String previousHash,
            String hash,
            String validatorId
    ) {
        this.index = index;
        this.timestamp = timestamp;
        this.type = type;
        this.payload = payload;
        this.previousHash = previousHash;
        this.hash = hash;
        this.validatorId = validatorId;
    }

    public int getIndex() {
        return index;
    }

    public void setIndex(int index) {
        this.index = index;
    }

    public String getTimestamp() {
        return timestamp;
    }

    public void setTimestamp(String timestamp) {
        this.timestamp = timestamp;
    }

    public BlockType getType() {
        return type;
    }

    public void setType(BlockType type) {
        this.type = type;
    }

    public Map<String, Object> getPayload() {
        return payload;
    }

    public void setPayload(Map<String, Object> payload) {
        this.payload = payload;
    }

    public String getPreviousHash() {
        return previousHash;
    }

    public void setPreviousHash(String previousHash) {
        this.previousHash = previousHash;
    }

    public String getHash() {
        return hash;
    }

    public void setHash(String hash) {
        this.hash = hash;
    }

    public String getValidatorId() {
        return validatorId;
    }

    public void setValidatorId(String validatorId) {
        this.validatorId = validatorId;
    }
}
