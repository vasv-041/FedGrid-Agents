"""Configuration settings loaded from environment variables."""

import os
from pathlib import Path
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Application settings for ml-service."""

    app_name: str = "FedGrid Agents ML Service"
    db_path: str = os.getenv("DB_PATH", "./fedgrid_ml.db")
    cors_origins: str = os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173",
    )
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-4-hydrogen")
    ledger_service_url: str = os.getenv(
        "LEDGER_SERVICE_URL", "http://localhost:8080"
    )
    sample_csv_path: str = os.getenv(
        "SAMPLE_CSV_PATH",
        str(
            Path(__file__).resolve().parents[2]
            / "sample-data"
            / "sample_energy.csv"
        ),
    )

    @property
    def cors_origin_list(self) -> list[str]:
        """Parse comma-separated CORS origins cleanly."""
        return [
            origin.strip()
            for origin in self.cors_origins.split(",")
            if origin.strip()
        ]


settings = Settings()
