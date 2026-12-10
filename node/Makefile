.PHONY: run fmt install service logs

PY ?= python3
PORT ?= 4001

run:
	$(PY) -m agent --mode=node --port=$(PORT)

fmt:
	ruff check --fix agent tests || true
	ruff format agent tests || true

install:
	bash install.sh

service:
	sudo systemctl restart autoscript-node
	sudo systemctl status autoscript-node --no-pager

logs:
	sudo journalctl -u autoscript-node -f -n 200
