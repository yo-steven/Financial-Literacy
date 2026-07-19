const form = document.getElementById('login-form');
const password = document.getElementById('password');
const error = document.getElementById('login-error');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.textContent = '';

  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: password.value }),
  });

  if (response.ok) {
    window.location.href = '/index.html';
    return;
  }

  const data = await response.json().catch(() => ({}));
  error.textContent = data.error || 'Could not sign in.';
});
