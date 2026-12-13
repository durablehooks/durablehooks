"""Seed a fresh, stopped local Alchemy stack for the operator Growth demo."""
import datetime
import json
import pathlib
import sqlite3


def database(table):
    files = pathlib.Path(".alchemy/local/d1").glob("*/*.sqlite")
    matches = []
    for path in files:
        db = sqlite3.connect(path)
        if db.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone():
            matches.append(db)
        else:
            db.close()
    if len(matches) != 1:
        raise SystemExit("Expected one local database containing " + table)
    return matches[0]


hour = 3600000
day = 24 * hour
today = datetime.datetime.now(datetime.timezone.utc).replace(
    hour=0, minute=0, second=0, microsecond=0
)
with database("organization") as control, database("usage_hourly") as ledger:
    if control.execute("SELECT 1 FROM organization LIMIT 1").fetchone():
        raise SystemExit("Use a fresh demo checkout with no workspaces")
    control.execute(
        'INSERT INTO organization(id,name,slug,"createdAt") VALUES (?,?,?,?)',
        ("org_synthetic", "Internal demo", "internal-demo", today.isoformat()),
    )
    for i in range(24):
        workspace = f"org_demo{i}"
        env = f"env_01JDK3V8Q2Z5X7W9B4N6M{i:05d}"
        signup = today - datetime.timedelta(days=52 - 2 * i)
        start = int(signup.timestamp()) * 1000
        control.execute(
            'INSERT INTO organization(id,name,slug,"createdAt") VALUES (?,?,?,?)',
            (workspace, f"Demo {i}", f"demo-{i}", signup.isoformat()),
        )
        control.execute(
            "INSERT INTO environments(id,workspace_id,slug,name,created_at) VALUES (?,?,?,?,?)",
            (env, workspace, f"demo-{i}", "Production", start),
        )
        if i < 3:
            details = dict(subscription=dict(
                id=f"demo{i}", plan="pro", start=start, end=start + 60 * day,
                status="active", cancel=False, next=None,
            ), grant=None, grace=None, checkoutUntil=0, payer=None, customer=None)
            control.execute(
                "INSERT INTO workspace_plans(workspace_id,plan,updated_at,details) VALUES (?,?,?,?)",
                (workspace, "pro", start, json.dumps(details)),
            )
        ledger.execute(
            "INSERT INTO usage_daily(environment_id,day,meter,quantity) VALUES (?,?,'billable',12500)",
            (env, int(today.timestamp()) * 1000 - day),
        )
        facts = []
        if i < 18:
            facts.append(("verified_receipts", start + hour))
        if i < 14:
            facts.append(("verified_dispatches", start + (2 + i) * hour))
        if i < 9:
            facts.append(("verified_receipts", start + 7 * day))
        if i < 6:
            facts.append(("verified_receipts", start + 30 * day))
        if i < 4:
            facts.append(("verified_recoveries", start + (2 + i) * hour))
        for meter, at in facts:
            ledger.execute(
                "INSERT INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES (?,?,?,1,1,?)",
                (env, at, meter, at),
            )
