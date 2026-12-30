package com.fedgrid.ledger.model;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/**
 * Detailed chain integrity verification report returned by GET /verify.
 */
public class VerificationResponse {

    @JsonProperty("valid")
    private boolean valid;

    @JsonProperty("total_blocks")
    private int totalBlocks;

    @JsonProperty("first_invalid_index")
    private Integer firstInvalidIndex;

    @JsonProperty("invalid_indices")
    private List<Integer> invalidIndices;

    @JsonProperty("reason")
    private String reason;

    public VerificationResponse() {
    }

    public VerificationResponse(
            boolean valid,
            int totalBlocks,
            Integer firstInvalidIndex,
            List<Integer> invalidIndices,
            String reason
    ) {
        this.valid = valid;
        this.totalBlocks = totalBlocks;
        this.firstInvalidIndex = firstInvalidIndex;
        this.invalidIndices = invalidIndices;
        this.reason = reason;
    }

    public boolean isValid() {
        return valid;
    }

    public int getTotalBlocks() {
        return totalBlocks;
    }

    public Integer getFirstInvalidIndex() {
        return firstInvalidIndex;
    }

    public List<Integer> getInvalidIndices() {
        return invalidIndices;
    }

    public String getReason() {
        return reason;
    }
}
