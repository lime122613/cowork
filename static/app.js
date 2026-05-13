const api = {
  create: "/api/create",
  join: "/api/join",
  projects: "/api/projects",
  project: (name, password) => `/api/project/${encodeURIComponent(name)}?password=${encodeURIComponent(password)}`,
  chatHistory: (name, password) => `/api/chat/${encodeURIComponent(name)}?password=${encodeURIComponent(password)}`,
  deleteProject: (name, password) => `/api/project/${encodeURIComponent(name)}?password=${encodeURIComponent(password)}`,
  ws: (name, password, username) => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const host = window.location.host;
    return `${protocol}//${host}/ws/${encodeURIComponent(name)}?password=${encodeURIComponent(password)}&username=${encodeURIComponent(username)}`;
  },
};

const query = new URLSearchParams(window.location.search);
const page = window.location.pathname;

function setMessage(text, isError = false) {
  const message = document.getElementById("message");
  if (message) {
    message.textContent = text;
    message.classList.toggle("error", isError);
  }
}

function getColorForName(name) {
  const colors = ["#38bdf8", "#a855f7", "#fb7185", "#f59e0b", "#34d399", "#60a5fa", "#f97316", "#e879f9"];
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash << 5) - hash + name.charCodeAt(i);
    hash |= 0;
  }
  return colors[Math.abs(hash) % colors.length];
}

function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`;
}

async function postJson(url, data) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "요청에 실패했습니다.");
  }

  return await res.json();
}

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error("요청에 실패했습니다.");
  }
  return await res.json();
}

async function deleteProject(name, password) {
  const res = await fetch(api.deleteProject(name, password), {
    method: "DELETE",
  });
  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.detail || "프로젝트 삭제에 실패했습니다.");
  }
}

async function loadProjectList() {
  try {
    const payload = await getJson(api.projects);
    const list = document.getElementById("projectList");
    list.innerHTML = "";
    if (payload.projects.length === 0) {
      list.innerHTML = "<li>등록된 프로젝트가 없습니다.</li>";
      return;
    }
    payload.projects.forEach((projectName) => {
      const item = document.createElement("li");
      const projectSpan = document.createElement("span");
      projectSpan.textContent = projectName;
      projectSpan.addEventListener("click", () => {
        document.getElementById("projectName").value = projectName;
      });
      const deleteBtn = document.createElement("button");
      deleteBtn.textContent = "삭제";
      deleteBtn.className = "delete-btn";
      deleteBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const password = prompt(`"${projectName}" 프로젝트를 삭제하려면 비밀번호를 입력하세요:`);
        if (password) {
          try {
            await deleteProject(projectName, password);
            setMessage(`"${projectName}" 프로젝트가 삭제되었습니다.`);
            await loadProjectList();
          } catch (err) {
            setMessage(err.message, true);
          }
        }
      });
      item.appendChild(projectSpan);
      item.appendChild(deleteBtn);
      list.appendChild(item);
    });
  } catch (err) {
    setMessage(err.message, true);
  }
}

async function initIndex() {
  const createBtn = document.getElementById("createBtn");
  const joinBtn = document.getElementById("joinBtn");

  await loadProjectList();

  createBtn.addEventListener("click", async () => {
    const username = document.getElementById("username").value.trim();
    const name = document.getElementById("projectName").value.trim();
    const password = document.getElementById("password").value.trim();

    if (!username) {
      setMessage("사용자 이름을 입력하세요.", true);
      return;
    }

    try {
      await postJson(api.create, { name, password });
      window.location.href = `/project?name=${encodeURIComponent(name)}&password=${encodeURIComponent(password)}&username=${encodeURIComponent(username)}`;
    } catch (err) {
      setMessage(err.message, true);
    }
  });

  joinBtn.addEventListener("click", async () => {
    const username = document.getElementById("username").value.trim();
    const name = document.getElementById("projectName").value.trim();
    const password = document.getElementById("password").value.trim();

    if (!username) {
      setMessage("사용자 이름을 입력하세요.", true);
      return;
    }

    try {
      await postJson(api.join, { name, password });
      window.location.href = `/project?name=${encodeURIComponent(name)}&password=${encodeURIComponent(password)}&username=${encodeURIComponent(username)}`;
    } catch (err) {
      setMessage(err.message, true);
    }
  });
}

async function appendChatMessage(username, text, createdAt, own = false) {
  const chatList = document.getElementById("chatList");
  const item = document.createElement("div");
  item.className = `chat-message${own ? " own" : ""}`;
  const color = getColorForName(username);
  item.innerHTML = `
    <div class="chat-username" style="color:${color};">${username} <span class="chat-time">${formatTimestamp(createdAt)}</span></div>
    <div class="chat-text">${text}</div>
  `;
  chatList.appendChild(item);
  chatList.scrollTop = chatList.scrollHeight;
}

async function loadChatHistory(name, password) {
  try {
    const response = await fetch(api.chatHistory(name, password));
    if (!response.ok) {
      return;
    }
    const payload = await response.json();
    payload.messages.forEach((message) => {
      appendChatMessage(message.username, message.message, message.created_at, false);
    });
  } catch (_) {
    // ignore history load failures
  }
}

async function initProject() {
  const name = query.get("name");
  const password = query.get("password");
  const username = query.get("username");
  const statusText = document.getElementById("statusText");
  const currentUserLabel = document.getElementById("currentUserLabel");
  const lastEditorLabel = document.getElementById("lastEditorLabel");
  const codeArea = document.getElementById("codeArea");
  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");

  if (!name || !password || !username) {
    window.location.href = "/";
    return;
  }

  const userColor = getColorForName(username);
  currentUserLabel.textContent = username;
  currentUserLabel.style.borderColor = userColor;
  currentUserLabel.style.color = userColor;

  let editor;
  let isRemoteUpdate = false;
  const loadInitialCode = async () => {
    try {
      const response = await fetch(api.project(name, password));
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.detail || "프로젝트를 불러오지 못했습니다.");
      }
      const payload = await response.json();
      editor.setValue(payload.code);
    } catch (err) {
      statusText.textContent = err.message;
    }
  };

  editor = CodeMirror.fromTextArea(codeArea, {
    mode: "python",
    theme: "default",
    lineNumbers: true,
    indentUnit: 4,
    tabSize: 4,
    matchBrackets: true,
    autofocus: true,
    extraKeys: { Tab: (cm) => cm.replaceSelection("  ") },
  });
  editor.setSize("100%", "520px");

  await loadChatHistory(name, password);

  const socket = new WebSocket(api.ws(name, password, username));
  let updateTimer = null;

  socket.addEventListener("open", () => {
    statusText.textContent = `프로젝트: ${name} | 실시간 협업 중`;
  });

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.type === "init") {
      isRemoteUpdate = true;
      editor.setValue(message.code);
      isRemoteUpdate = false;
      return;
    }

    if (message.type === "update") {
      if (editor.getValue() !== message.code) {
        isRemoteUpdate = true;
        editor.setValue(message.code);
        isRemoteUpdate = false;
      }
      lastEditorLabel.textContent = `마지막 편집자: ${message.username}`;
      lastEditorLabel.style.color = getColorForName(message.username);
      return;
    }

    if (message.type === "chat") {
      appendChatMessage(message.username, message.text, message.created_at, message.username === username);
      return;
    }
  });

  socket.addEventListener("close", () => {
    statusText.textContent = "서버 연결이 끊겼습니다. 페이지를 새로고침해주세요.";
  });

  editor.on("change", () => {
    if (isRemoteUpdate || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    clearTimeout(updateTimer);
    updateTimer = setTimeout(() => {
      socket.send(JSON.stringify({ type: "update", code: editor.getValue() }));
    }, 250);
  });

  chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    socket.send(JSON.stringify({ type: "chat", text }));
    chatInput.value = "";
    appendChatMessage(username, text, new Date().toISOString(), true);
  });
}

if (page === "/") {
  initIndex();
} else if (page === "/project") {
  initProject();
}
