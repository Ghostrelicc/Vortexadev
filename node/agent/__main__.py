"""Enables `python3 -m agent`."""
from .main import _main
import asyncio

if __name__ == "__main__":
    asyncio.run(_main())
