// Netlify Function: David's to-do list API for Jeeves (and other trusted automations)
// Auth: x-api-key header (same key as jeeves-api)
//
// GET  ?action=list                    → open tasks + projects
// POST { action: "add", text, project?, priority?, deadline?, from? }
// POST { action: "complete", taskId }  (or { match: "text fragment" })
// POST { action: "update", taskId, text?, priority?, deadline?, project?, delegatedTo? }
// POST { action: "delete", taskId }
//
// Tasks added here arrive highlighted on David's list as "from Jeeves"
// (or whatever `from` says) until David taps OK.

const API_KEY = "jeeves_90fb032d092b88fa46416010a28c8586d574e17f12867da8";
const DB_URL = "https://iosvevycvqviaonsxsnq.supabase.co";
const DB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imlvc3ZldnljdnF2aWFvbnN4c25xIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYxNzA5NDMsImV4cCI6MjA5MTc0Njk0M30.IMpyt1CqwKUbM4aW0vyC0fxgNUvyNOSzk3aP9v_Iw-Q";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, x-api-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json",
};
const H = { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" };

async function readRow() {
  const res = await fetch(`${DB_URL}/rest/v1/dashboard_state?id=eq.p_davidtodo&select=state`, { headers: H });
  if (!res.ok) throw new Error("Supabase read " + res.status);
  const rows = await res.json();
  const state = rows.length > 0 && rows[0].state ? rows[0].state : {};
  return {
    todos: Array.isArray(state.davidTodos) ? state.davidTodos : [],
    projects: Array.isArray(state.davidTodoProjects) ? state.davidTodoProjects : [],
    signal: state.davidSignal || {},
  };
}

async function writeRow(data) {
  const res = await fetch(`${DB_URL}/rest/v1/dashboard_state`, {
    method: "POST", headers: H,
    body: JSON.stringify({
      id: "p_davidtodo",
      state: { davidTodos: data.todos, davidTodoProjects: data.projects, davidSignal: data.signal },
      updated_at: new Date().toISOString(),
      updated_by: "david-todo-api",
    }),
  });
  if (!res.ok) throw new Error("Supabase write " + res.status);
}

const slim = (t, projects) => ({
  id: t.id, text: t.text, done: !!t.done,
  project: (projects.find(p => p.id === t.projectId) || {}).name || null,
  priority: t.priority || "normal", deadline: t.deadline || null,
  delegated: !!t.delegated, delegatedTo: t.who || null, from: t.fromName || null,
});

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers: CORS, body: "" };
  const key = event.headers["x-api-key"] || event.headers["X-Api-Key"];
  if (!key || key !== API_KEY) return { statusCode: 401, headers: CORS, body: JSON.stringify({ error: "Unauthorized" }) };

  try {
    const params = event.httpMethod === "GET" ? (event.queryStringParameters || {}) : JSON.parse(event.body || "{}");
    const action = (params.action || "list").toLowerCase();
    const data = await readRow();

    if (action === "list") {
      return { statusCode: 200, headers: CORS, body: JSON.stringify({
        ok: true,
        openTasks: data.todos.filter(t => !t.done).map(t => slim(t, data.projects)),
        doneToday: data.todos.filter(t => t.done && (t.completedAt || "").slice(0, 10) === new Date().toISOString().slice(0, 10)).map(t => slim(t, data.projects)),
        projects: data.projects.map(p => p.name),
      }) };
    }

    const findTask = () => {
      if (params.taskId) return data.todos.find(t => t.id === params.taskId);
      if (params.match) {
        const q = String(params.match).toLowerCase();
        const open = data.todos.filter(t => !t.done && t.text.toLowerCase().includes(q));
        if (open.length === 1) return open[0];
        if (open.length > 1) throw new Error("Ambiguous match — " + open.length + " open tasks contain \"" + params.match + "\"");
      }
      return null;
    };
    const projectIdByName = (name) => {
      if (!name) return "";
      const p = data.projects.find(x => x.name.toLowerCase() === String(name).toLowerCase());
      return p ? p.id : "";
    };
    const validPrio = (p) => ["low", "normal", "high", "urgent"].includes(p) ? p : "normal";

    if (action === "add") {
      if (!params.text || !String(params.text).trim()) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: "text required" }) };
      const task = {
        id: "dt-" + Date.now() + Math.random().toString(36).slice(2, 5),
        text: String(params.text).trim(),
        projectId: projectIdByName(params.project),
        who: "", priority: validPrio(params.priority), deadline: params.deadline || "",
        delegated: false, fromName: params.from || "Jeeves", seen: false,
        done: false, createdAt: new Date().toISOString(),
      };
      data.todos.push(task);
      await writeRow(data);
      return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, task: slim(task, data.projects) }) };
    }

    if (action === "complete" || action === "update" || action === "delete") {
      const task = findTask();
      if (!task) return { statusCode: 404, headers: CORS, body: JSON.stringify({ error: "Task not found (use taskId from list, or a unique match)" }) };
      if (action === "complete") {
        task.done = true; task.completedAt = new Date().toISOString();
      } else if (action === "delete") {
        data.todos = data.todos.filter(t => t.id !== task.id);
      } else {
        if (params.text) task.text = String(params.text).trim();
        if (params.priority) task.priority = validPrio(params.priority);
        if (params.deadline !== undefined) task.deadline = params.deadline || "";
        if (params.project !== undefined) task.projectId = projectIdByName(params.project);
        if (params.delegatedTo !== undefined) { task.delegated = !!params.delegatedTo; task.who = params.delegatedTo || ""; }
      }
      await writeRow(data);
      return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, task: action === "delete" ? { id: task.id, deleted: true } : slim(task, data.projects) }) };
    }

    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: "Unknown action: " + action }) };
  } catch (e) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: e.message }) };
  }
};
