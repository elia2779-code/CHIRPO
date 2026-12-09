import jwt from 'jsonwebtoken';

const SECRET = process.env.JWT_SECRET || 'cambia-esto';
if (!process.env.JWT_SECRET) console.warn('AVISO: JWT_SECRET no está definido, usando uno inseguro');

export const signToken = (user) =>
  jwt.sign({ id: user.id, name: user.display_name }, SECRET, { expiresIn: '30d' });

export const verifyToken = (token) => jwt.verify(token, SECRET);

export function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: 'No autorizado' });
  }
}
