import subprocess
import sys
import os
import time

def run():
    # Start backend
    print("Starting backend...")
    subprocess.Popen([sys.executable, "/tmp/run_backend.py"], stdout=open("/tmp/backend_stdout.log", "w"), stderr=open("/tmp/backend_stderr.log", "w"))
    
    # Start frontend (Vite dev server)
    print("Starting frontend...")
    # Vite is already running in this sandbox, so we don't need to start it.
    # We just need to proxy /api to 8001.

run()
