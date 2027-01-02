.PHONY: install test run

# The project's virtual environment when it exists. A bare `pytest` or
# `python` may be another interpreter, without the project's dependencies.
PYTHON ?= $(if $(wildcard .venv/bin/python),.venv/bin/python,python3)

install:
	$(PYTHON) -m pip install -r requirements.txt

# DVF tests only: dpe/ has its own dependencies and is not collected here.
test:
	$(PYTHON) -m pytest tests -v

run:
	$(PYTHON) -m src.main --help
