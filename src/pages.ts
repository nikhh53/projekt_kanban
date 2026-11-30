const head = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Projekt Fahrschulsim</title>
<link rel="stylesheet" href="/style.css">
</head>`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char] as string);
}

export function loginPage(error?: string): string {
  return `${head}
<body class="login-body">
<main class="login">
<h1>Projekt Fahrschulsim</h1>
<p>Aufgaben-Board für die Klasse. Melde dich mit Discord an, du brauchst dafür nur deinen Account auf dem Klassen-Server.</p>
${error ? `<p class="login-error" role="alert">${escapeHtml(error)}</p>` : ""}
<a class="button primary" href="/login">Mit Discord anmelden</a>
</main>
</body>
</html>`;
}

export function shellPage(): string {
  return `${head}
<body>
<div id="app"></div>
<noscript><p class="login-error">Für das Board wird JavaScript gebraucht.</p></noscript>
<script type="module" src="/app.js"></script>
</body>
</html>`;
}
