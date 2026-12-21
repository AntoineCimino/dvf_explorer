import json

from src.receipt import RunReceipt
from src.run_summary import build_summary, main


def receipt(**counters):
    run = RunReceipt()
    run.add(**counters)
    return run


def test_new_version_counters():
    notice, alert = build_summary(receipt(years_published=2, files_downloaded=2, rows_added=12).finish())
    assert notice.startswith("new_version=yes years_checked=0 years_skipped=0 years_published=2 files_downloaded=2 ")
    assert "rows_added=12 " in notice and " duration_seconds=" in notice
    assert alert is None


def test_unchanged_week_downloads_nothing_and_is_healthy():
    notice, alert = build_summary(receipt(years_checked=6, years_skipped=6).finish())
    assert notice.startswith("new_version=no ") and "files_downloaded=0" in notice
    assert alert is None


def test_removed_rows_alert():
    payload = receipt(years_published=1, rows_removed=7).finish()
    assert payload["status"] == "alert"
    assert "7 rows" in build_summary(payload)[1]


def test_failed_run_is_never_healthy():
    run = receipt(years_checked=6, files_downloaded=6)
    run.enter("upload")
    _, alert = build_summary(run.finish(failed=True))
    assert "upload_failed" in alert


def test_missing_or_unfinished_receipt_alerts(tmp_path, capsys):
    path = tmp_path / "receipt.json"
    assert main([str(path)]) == 0
    RunReceipt(path).start()
    assert json.loads(path.read_text())["status"] == "running"
    assert main([str(path)]) == 0
    out = capsys.readouterr().out.splitlines()
    assert [line.split("::")[1] for line in out] == ["notice title=run-summary", "warning title=run-alert"] * 2
