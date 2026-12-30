package com.fedgrid.ledger.model;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.util.Map;

/**
 * Request payload for appending a new block via POST /blocks.
 */
public class CreateBlockRequest {

    @NotNull(message = "Block type is required")
    @JsonProperty("type")
    private BlockType type;

    @NotNull(message = "Block payload is required")
    @JsonProperty("payload")
    private Map<String, Object> payload;

    @NotBlank(message = "validator_id is required for Proof-of-Authority validation")
    @JsonProperty("validator_id")
    private String validatorId;

    public CreateBlockRequest() {
    }

    public CreateBlockRequest(BlockType type, Map<String, Object> payload, String validatorId) {
        this.type = type;
        this.payload = payload;
        this.validatorId = validatorId;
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

    public String getValidatorId() {
        return validatorId;
    }

    public void setValidatorId(String validatorId) {
        this.validatorId = validatorId;
    }
}
