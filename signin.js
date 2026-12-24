// The old Workground sign-in page, wired to Workground 2.0.
const $ = id => document.getElementById(id);
const invite = /^#invite\/(\w+)$/.exec(location.hash)?.[1];

async function post(url, body) {
  const res = await fetch(`/api/${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
}
function submit(form, button, message, work) {
  $(form).addEventListener('submit', async event => {
    event.preventDefault();
    $(message).textContent = '';
    $(button).disabled = true;
    try { await work(); location.replace('./'); }
    catch (error) { $(message).textContent = error.message; $(button).disabled = false; }
  });
}
$('revealPassword').addEventListener('click', () => {
  const field = $('password');
  field.type = field.type === 'password' ? 'text' : 'password';
  $('revealPassword').textContent = field.type === 'password' ? 'Show' : 'Hide';
});
submit('loginForm', 'submitButton', 'message', () => post('login', { email: $('email').value, password: $('password').value }));
// Accounts are made by invite here, so there is no self-serve reset or sign-up yet.
$('showReset').addEventListener('click', () => { $('message').textContent = 'Password reset is not set up yet. Ask whoever invited you.'; });
$('showSignup').addEventListener('click', () => { $('message').textContent = 'Accounts are made by invite. Ask your agency for a link.'; });

if (invite) {
  document.body.classList.add('reset-mode', 'has-reset-token');
  const form = $('resetForm');
  form.querySelector('.form-eyebrow').textContent = 'You are invited';
  form.querySelector('h2').textContent = 'Create your password.';
  $('resetIntro').textContent = 'Use 10 or more characters.';
  $('resetEmail').closest('.field').hidden = true;
  $('resetShowLogin').closest('.help').hidden = true;
  $('resetButton').textContent = 'Enter your Workground';
  submit('resetForm', 'resetButton', 'resetMessage', () => {
    if ($('resetPassword').value !== $('resetConfirm').value) throw new Error('The passwords do not match');
    return post('accept-invite', { token: invite, password: $('resetPassword').value });
  });
} else if (window.DEMO) {
  $('email').value = 'demo@rose.test';
  $('password').value = 'demo-only-password';
  $('message').textContent = 'Demo: press Sign in. Nothing is checked or sent.';
}
