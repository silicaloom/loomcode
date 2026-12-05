PYTHON ?= $(shell if [ -x .venv/bin/python ]; then echo .venv/bin/python; else echo python3; fi)
RUFF ?= $(shell if [ -x .venv/bin/ruff ]; then echo .venv/bin/ruff; else echo ruff; fi)
NODE ?= node
COVERAGE_FLOOR ?= 85

.PHONY: check e2e format lint unit adapter docs trace context budget

.DEFAULT_GOAL := check

# Everything CI runs, all offline with zero model calls (R6, R15).
check: format lint unit adapter docs trace context budget

format:
	$(RUFF) format --check loom tests scripts templates/check-docs.py

lint:
	$(RUFF) check loom tests scripts templates/check-docs.py

unit:
	$(PYTHON) -m pytest tests/unit -q \
		--cov=loom --cov=templates --cov-report=term-missing \
		--cov-fail-under=$(COVERAGE_FLOOR)

adapter:
	@test -f adapters/pi/index.test.ts || { echo "missing adapters/pi/index.test.ts"; exit 1; }
	@test -f adapters/pi/core.test.ts || { echo "missing adapters/pi/core.test.ts"; exit 1; }
	$(NODE) --test adapters/pi/*.test.ts

docs:
	$(PYTHON) scripts/check-docs.py .

trace:
	$(PYTHON) scripts/loom.py trace

context:
	$(PYTHON) scripts/loom.py context --check

# A per-slice context regression line (R12, R14); it never gates on cost.
budget:
	-@$(PYTHON) scripts/loom.py budget

e2e:
	$(PYTHON) -m pytest tests/e2e -q
