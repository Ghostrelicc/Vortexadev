import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import pytest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent.handshake import handshake


@pytest.mark.parametrize("url", ["http://panel.example.com", "https:///missing-host", "https://user:password@panel.example.com"])
def test_insecure_panel_is_rejected_before_any_enrollment_request(url):
    with patch("agent.handshake.async_client") as client:
        with pytest.raises(ValueError, match="HTTPS"):
            asyncio.run(handshake(SimpleNamespace(master=url)))
        client.assert_not_called()