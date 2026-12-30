package com.fedgrid.ledger.controller;

import com.fedgrid.ledger.model.Block;
import com.fedgrid.ledger.model.ChainResponse;
import com.fedgrid.ledger.model.CreateBlockRequest;
import com.fedgrid.ledger.model.VerificationResponse;
import com.fedgrid.ledger.service.BlockchainService;
import com.fedgrid.ledger.service.BlockchainService.UnauthorizedValidatorException;
import jakarta.validation.Valid;
import java.util.Arrays;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * REST controller exposing blockchain append, read, verification, and demo tamper endpoints.
 */
@RestController
public class LedgerController {

    private final BlockchainService blockchainService;

    public LedgerController(BlockchainService blockchainService) {
        this.blockchainService = blockchainService;
    }

    @GetMapping("/health")
    public Map<String, String> health() {
        return Map.of("status", "ok", "service", "ledger-service");
    }

    @PostMapping("/blocks")
    public ResponseEntity<Block> appendBlock(@Valid @RequestBody CreateBlockRequest request) {
        Block created = blockchainService.appendBlock(request);
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @GetMapping("/chain")
    public ChainResponse getChain() {
        return blockchainService.getChain();
    }

    @GetMapping("/blocks/{index}")
    public ResponseEntity<?> getBlock(@PathVariable int index) {
        Block block = blockchainService.getBlockByIndex(index);
        if (block == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("message", "Block #" + index + " not found."));
        }
        return ResponseEntity.ok(block);
    }

    @GetMapping("/verify")
    public VerificationResponse verifyChain() {
        return blockchainService.verifyChain();
    }

    @PostMapping("/admin/tamper/{index}")
    public ResponseEntity<?> tamperBlock(@PathVariable int index) {
        Block tampered = blockchainService.tamperBlock(index);
        if (tampered == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("message", "Block #" + index + " not found for tampering."));
        }
        return ResponseEntity.ok(Map.of(
                "message", "Block #" + index + " payload corrupted for demo verification check.",
                "block", tampered
        ));
    }

    @PostMapping("/admin/reset")
    public Map<String, Object> resetChain() {
        blockchainService.createGenesisChain();
        return Map.of(
                "message", "Ledger reset to clean genesis block.",
                "length", 1
        );
    }

    @ExceptionHandler(UnauthorizedValidatorException.class)
    public ResponseEntity<Map<String, String>> handleUnauthorizedValidator(UnauthorizedValidatorException ex) {
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("message", ex.getMessage()));
    }

    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<Map<String, String>> handleBadRequest(IllegalArgumentException ex) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of("message", ex.getMessage()));
    }

    @Configuration
    static class CorsConfig {
        @Bean
        WebMvcConfigurer corsConfigurer(
                @Value("${ledger.cors.origins:http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173}")
                        String corsOriginsCsv
        ) {
            String[] origins = Arrays.stream(corsOriginsCsv.split(","))
                    .map(String::trim)
                    .filter(s -> !s.isEmpty())
                    .toArray(String[]::new);

            return new WebMvcConfigurer() {
                @Override
                public void addCorsMappings(CorsRegistry registry) {
                    registry.addMapping("/**")
                            .allowedOrigins(origins)
                            .allowedMethods("GET", "POST", "PUT", "DELETE", "OPTIONS")
                            .allowedHeaders("*");
                }
            };
        }
    }
}
