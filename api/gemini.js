// Серверный прокси для ИИ: ключ хранится на сервере (Vercel), посетителям ключ не нужен.
// Переменные окружения Vercel: GEMINI_API_KEY (обязательно), GEMINI_MODEL (по желанию).
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 20; // не больше 20 запросов в минуту с одного адреса
}
const fail = (res, code, msg) => res.status(code).json({ error: { message: msg } });

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  if (!process.env.GEMINI_API_KEY) return fail(res, 500, "GEMINI_API_KEY is not set");
  const ip = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (limited(ip)) return fail(res, 429, "Too many requests");

  const b = req.body || {};
  if (!Array.isArray(b.contents) || b.contents.length === 0 || b.contents.length > 20) return fail(res, 400, "bad contents");
  const payload = {
    systemInstruction: b.systemInstruction,
    contents: b.contents,
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: Math.min(Number((b.generationConfig || {}).maxOutputTokens) || 1800, 2000)
    }
  };
  const bodyText = JSON.stringify(payload);
  if (bodyText.length > 150000) return fail(res, 413, "Request too large");

  const models = [process.env.GEMINI_MODEL, "gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"]
    .filter((m, i, a) => m && a.indexOf(m) === i);
  let last = { status: 502, json: { error: { message: "AI service unavailable" } } };
  for (const model of models) {
    try {
      const r = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
        { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY }, body: bodyText }
      );
      const j = await r.json().catch(() => ({}));
      if (r.ok) return res.status(200).json(j);
      const msg = String((j.error && j.error.message) || "");
      last = { status: r.status, json: j };
      // неверное имя модели: пробуем следующую; прочие ошибки возвращаем как есть
      if (r.status === 404 || (r.status === 400 && /model/i.test(msg))) continue;
      return res.status(r.status).json(j);
    } catch (e) {
      last = { status: 502, json: { error: { message: "network error" } } };
    }
  }
  return res.status(last.status).json(last.json);
};

module.exports.config = { api: { bodyParser: { sizeLimit: "300kb" } } };
