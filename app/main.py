import asyncio
import datetime
import sqlite3
from collections import defaultdict
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, status, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = BASE_DIR / "projects.db"

app = FastAPI()
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")

rooms: dict[str, set[WebSocket]] = defaultdict(set)
room_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


def get_db_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = get_db_connection()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS projects (
            name TEXT PRIMARY KEY,
            password TEXT NOT NULL,
            code TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS project_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_name TEXT NOT NULL,
            username TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY(project_name) REFERENCES projects(name)
        )
        """
    )
    conn.commit()
    conn.close()


@app.on_event("startup")
async def startup_event() -> None:
    init_db()


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(BASE_DIR / "static" / "index.html")


@app.get("/project")
async def project_page() -> FileResponse:
    return FileResponse(BASE_DIR / "static" / "project.html")


@app.post("/api/create")
async def create_project(request: Request) -> JSONResponse:
    data = await request.json()
    name = data.get("name", "").strip()
    password = data.get("password", "").strip()

    if not name or not password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="프로젝트명과 비밀번호를 입력하세요.")

    conn = get_db_connection()
    try:
        conn.execute(
            "INSERT INTO projects (name, password, code) VALUES (?, ?, ?)",
            (name, password, "# 여기에 파이썬 코드를 작성하세요.\n"),
        )
        conn.commit()
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="이미 존재하는 프로젝트 이름입니다.")
    finally:
        conn.close()

    return JSONResponse({"success": True})


@app.get("/api/projects")
async def list_projects() -> JSONResponse:
    conn = get_db_connection()
    rows = conn.execute("SELECT name FROM projects ORDER BY name COLLATE NOCASE").fetchall()
    conn.close()
    return JSONResponse({"projects": [row["name"] for row in rows]})


@app.delete("/api/project/{name}")
async def delete_project(name: str, password: str) -> JSONResponse:
    conn = get_db_connection()
    project = conn.execute(
        "SELECT name FROM projects WHERE name = ? AND password = ?",
        (name, password),
    ).fetchone()

    if not project:
        conn.close()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="프로젝트를 찾을 수 없거나 비밀번호가 틀렸습니다.")

    conn.execute("DELETE FROM project_messages WHERE project_name = ?", (name,))
    conn.execute("DELETE FROM projects WHERE name = ?", (name,))
    conn.commit()
    conn.close()
    return JSONResponse({"success": True})


@app.get("/api/chat/{name}")
async def get_chat_history(name: str, password: str) -> JSONResponse:
    conn = get_db_connection()
    project = conn.execute(
        "SELECT name FROM projects WHERE name = ? AND password = ?",
        (name, password),
    ).fetchone()

    if not project:
        conn.close()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="프로젝트를 찾을 수 없거나 비밀번호가 틀렸습니다.")

    rows = conn.execute(
        "SELECT username, message, created_at FROM project_messages WHERE project_name = ? ORDER BY id",
        (name,),
    ).fetchall()
    conn.close()
    return JSONResponse({
        "messages": [
            {"username": row["username"], "message": row["message"], "created_at": row["created_at"]}
            for row in rows
        ]
    })


@app.get("/api/project/{name}")
async def get_project_code(name: str, password: str) -> JSONResponse:
    conn = get_db_connection()
    project = conn.execute(
        "SELECT code FROM projects WHERE name = ? AND password = ?",
        (name, password),
    ).fetchone()
    conn.close()

    if not project:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="프로젝트를 찾을 수 없거나 비밀번호가 틀렸습니다.")

    return JSONResponse({"code": project["code"]})


def save_chat_message(project_name: str, username: str, message: str) -> None:
    conn = get_db_connection()
    conn.execute(
        "INSERT INTO project_messages (project_name, username, message, created_at) VALUES (?, ?, ?, ?)",
        (project_name, username, message, datetime.datetime.utcnow().isoformat()),
    )
    conn.commit()
    conn.close()


async def broadcast_message(project_name: str, message: dict, sender: WebSocket | None = None) -> None:
    async with room_locks[project_name]:
        receivers = [ws for ws in rooms[project_name] if ws is not sender] if sender else list(rooms[project_name])
        for websocket in receivers:
            try:
                await websocket.send_json(message)
            except RuntimeError:
                pass


@app.websocket("/ws/{project_name}")
async def websocket_endpoint(websocket: WebSocket, project_name: str):
    await websocket.accept()
    password = websocket.query_params.get("password", "").strip()
    username = websocket.query_params.get("username", "").strip() or "익명"

    conn = get_db_connection()
    project = conn.execute(
        "SELECT code FROM projects WHERE name = ? AND password = ?",
        (project_name, password),
    ).fetchone()
    conn.close()

    if not project:
        await websocket.close(code=1008)
        return

    rooms[project_name].add(websocket)

    try:
        await websocket.send_json({"type": "init", "code": project["code"]})
        await broadcast_message(
            project_name,
            {"type": "presence", "username": username},
            websocket,
        )

        while True:
            message = await websocket.receive_json()
            message_type = message.get("type")
            if message_type == "update":
                code = message.get("code", "")
                conn = get_db_connection()
                conn.execute(
                    "UPDATE projects SET code = ? WHERE name = ?",
                    (code, project_name),
                )
                conn.commit()
                conn.close()
                await broadcast_message(
                    project_name,
                    {"type": "update", "code": code, "username": username},
                    websocket,
                )
            elif message_type == "chat":
                text = message.get("text", "").strip()
                if not text:
                    continue
                save_chat_message(project_name, username, text)
                await broadcast_message(
                    project_name,
                    {
                        "type": "chat",
                        "username": username,
                        "text": text,
                        "created_at": datetime.datetime.utcnow().isoformat(),
                    },
                    websocket,
                )
    except WebSocketDisconnect:
        pass
    finally:
        rooms[project_name].discard(websocket)
