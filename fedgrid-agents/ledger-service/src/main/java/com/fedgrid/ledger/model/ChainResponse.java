package com.fedgrid.ledger.model;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/**
 * Response payload for GET /chain containing all blocks and PoA validator list.
 */
public class ChainResponse {

    @JsonProperty("length")
    private int length;

    @JsonProperty("validators")
    private List<String> validators;

    @JsonProperty("blocks")
    private List<Block> blocks;

    public ChainResponse() {
    }

    public ChainResponse(int length, List<String> validators, List<Block> blocks) {
        this.length = length;
        this.validators = validators;
        this.blocks = blocks;
    }

    public int getLength() {
        return length;
    }

    public List<String> getValidators() {
        return validators;
    }

    public List<Block> getBlocks() {
        return blocks;
    }
}
