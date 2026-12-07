"""The local owner's workspace directory. Existing GDBox clients read its JSON projection."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import tempfile
import uuid


def atomic_text(path, text):
    with tempfile.NamedTemporaryFile("w", encoding="utf8", dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        f.write(text)
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def items(db):
    return [dict(row) for row in db.execute("""SELECT b.id,b.name,l.token FROM local_entries l
        JOIN bots b ON b.id=l.id ORDER BY l.rowid""")]


def insert(db, name, ident):
    key = secrets.token_urlsafe(32)
    db.execute("INSERT INTO bots VALUES(?,?,?)", (ident, name, hashlib.sha256(key.encode()).hexdigest()))
    db.execute("INSERT INTO local_entries VALUES(?,?)", (ident,key))


def project_file(database, state):
    path = state / "local-bots.json"
    with database() as db:
        # Serialize projections across retries, competing HTTP requests and the launcher.
        db.execute("BEGIN IMMEDIATE")
        # Legacy Windows clients may read this UTF-8 file with the system code page.
        content = json.dumps(items(db), ensure_ascii=True)
        if not path.exists() or path.read_text(encoding="utf8") != content:
            atomic_text(path, content)


def bootstrap(database, state):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS local_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1), token TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS local_entries(id TEXT PRIMARY KEY, token TEXT NOT NULL)")
        owner = db.execute("SELECT token FROM local_owner").fetchone()
        if owner:
            key = owner[0]
        else:
            path = state / "local-bots.json"
            if path.exists():
                legacy = json.loads(path.read_text(encoding="utf8"))
                if not isinstance(legacy, list) or not legacy:
                    raise ValueError("原有工作台目录无效，已保留原文件。")
                for bot in legacy:
                    digest = hashlib.sha256(bot["token"].encode()).hexdigest()
                    if not db.execute("SELECT 1 FROM bots WHERE id=? AND auth=?", (bot["id"],digest)).fetchone():
                        raise ValueError("工作台与原有凭据不匹配，请恢复同一份数据备份。")
                    db.execute("INSERT INTO local_entries VALUES(?,?)", (bot["id"],bot["token"]))
            else:
                for name in ("项目 A","项目 B"):
                    insert(db, name, str(uuid.uuid4()))
            key = secrets.token_urlsafe(32)
            db.execute("INSERT INTO local_owner VALUES(1,?)", (key,))
    project_file(database,state)
    return key


def save(db, data):
    if not isinstance(data,dict) or not isinstance(data.get("name"),str):
        raise ValueError("请填写工作台名称")
    name = data["name"].strip()
    if not 1 <= len(name) <= 60 or any(ord(c) < 32 for c in name):
        raise ValueError("名称须为 1 至 60 个可显示字符")
    ident = str(uuid.UUID(str(data.get("id"))))
    action = data.get("action")
    db.execute("BEGIN IMMEDIATE")
    row = db.execute("SELECT name FROM bots JOIN local_entries USING(id) WHERE id=?", (ident,)).fetchone()
    if action == "create" and row and row[0] == name:
        return
    if db.execute("SELECT 1 FROM bots JOIN local_entries USING(id) WHERE name=? AND id!=?",(name,ident)).fetchone():
        raise ValueError("此名称已被使用")
    if action == "rename" and row:
        db.execute("UPDATE bots SET name=? WHERE id=?", (name,ident))
    elif action == "create" and not db.execute("SELECT 1 FROM bots WHERE id=?", (ident,)).fetchone():
        insert(db,name,ident)
    else:
        raise ValueError("工作台已变更，请刷新后再试")
