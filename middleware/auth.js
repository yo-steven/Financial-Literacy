exports.requireAuth = function requireAuth(req, res, next) {
  if (req.session && req.session.authenticated) return next();

  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  return res.redirect('/login.html');
};
