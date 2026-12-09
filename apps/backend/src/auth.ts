import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Router, type CookieOptions, type RequestHandler, type Response } from 'express';
import { credentialsSchema, loginSchema, resetPasswordSchema } from '@queueforge/shared';
import { SessionModel, UserModel, type Types } from '@queueforge/shared/db';
import { isDuplicate } from '@queueforge/shared/jobs';
import { bearer, HttpError, objectId } from './http.js';

const cookieName = 'qf_refresh';
const refreshLifetime = 30 * 24 * 60 * 60 * 1000;
const dummyPasswordHash = '$2b$12$gApc16ay8UFsZr61Ke1Eae.nMSm1r6HNJkbn30RzUv4jZvmePo6Gi';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const newApiKey = () => 'qf_' + randomBytes(32).toString('base64url');
export const newSecretKey = () => 'qfsk_' + randomBytes(24).toString('base64url');

/** Constant-time comparison of a submitted secret key against the stored SHA-256 hash. */
function sameSecret(submitted: string | undefined, storedHash: string) {
  const expected = Buffer.from(storedHash, 'hex');
  const actual = Buffer.from(hash(submitted ?? ''), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function auth(secret: string, secure: boolean) {
  const router = Router();
  const cookie: CookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/api/auth' };
  const access = (id: Types.ObjectId, email: string) => ({
    accessToken: jwt.sign({}, secret, { subject: id.toString(), expiresIn: '15m', issuer: 'queueforge', algorithm: 'HS256' }),
    user: { id, email },
  });

  async function issue(response: Response, user: { _id: Types.ObjectId; email: string }) {
    const token = randomBytes(40).toString('base64url');
    await SessionModel.create({
      userId: user._id,
      tokenHash: hash(token),
      expiresAt: new Date(Date.now() + refreshLifetime),
    });
    response.cookie(cookieName, token, { ...cookie, maxAge: refreshLifetime });
    return access(user._id, user.email);
  }

  router.post('/signup', async (request, response) => {
    const { email, password } = credentialsSchema.parse(request.body);
    const passwordHash = await bcrypt.hash(password, 12);
    const secretKey = newSecretKey();
    try {
      const user = await UserModel.create({ email, passwordHash, secretKeyHash: hash(secretKey) });
      // The plain secret key leaves the server only in this response.
      response.status(201).json({ ...await issue(response, user), secretKey });
    } catch (error) {
      if (isDuplicate(error)) throw new HttpError(409, 'An account already uses that email');
      throw error;
    }
  });

  router.post('/login', async (request, response) => {
    const { email, password, secretKey } = loginSchema.parse(request.body);
    const user = await UserModel.findOne({ email }).lean();
    const validPassword = await bcrypt.compare(password, user?.passwordHash ?? dummyPasswordHash);
    // Accounts created before secret keys existed have no hash yet; they receive one on this sign-in.
    const validKey = !user?.secretKeyHash || sameSecret(secretKey, user.secretKeyHash);
    if (!user || !validPassword || !validKey) throw new HttpError(401, 'Invalid email, password or secret key');
    if (user.secretKeyHash) return response.json(await issue(response, user));

    const issued = newSecretKey();
    await UserModel.updateOne({ _id: user._id, secretKeyHash: { $exists: false } }, { $set: { secretKeyHash: hash(issued) } });
    response.json({ ...await issue(response, user), secretKey: issued });
  });

  router.post('/reset-password', async (request, response) => {
    const { email, password, secretKey } = resetPasswordSchema.parse(request.body);
    const user = await UserModel.findOne({ email }).lean();
    if (!user?.secretKeyHash || !sameSecret(secretKey, user.secretKeyHash)) {
      throw new HttpError(401, 'Email or secret key is incorrect');
    }
    await UserModel.updateOne({ _id: user._id }, {
      $set: { passwordHash: await bcrypt.hash(password, 12), passwordChangedAt: new Date() },
    });
    // Whoever knew the old password may hold a session; sign every device out.
    await SessionModel.deleteMany({ userId: user._id });
    response.json(await issue(response, user));
  });

  router.post('/refresh', async (request, response) => {
    const previous = request.cookies[cookieName];
    if (typeof previous !== 'string') throw new HttpError(401, 'Sign in to continue');

    const token = randomBytes(40).toString('base64url');
    const session = await SessionModel.findOneAndUpdate(
      { tokenHash: hash(previous), expiresAt: { $gt: new Date() } },
      { $set: { tokenHash: hash(token), expiresAt: new Date(Date.now() + refreshLifetime) } },
    ).lean();
    if (!session) throw new HttpError(401, 'Session expired');

    const user = await UserModel.findById(session.userId).lean();
    if (!user) throw new HttpError(401, 'Account is unavailable');
    response.cookie(cookieName, token, { ...cookie, maxAge: refreshLifetime }).json(access(user._id, user.email));
  });

  router.post('/logout', async (request, response) => {
    const token = request.cookies[cookieName];
    if (typeof token === 'string') await SessionModel.deleteOne({ tokenHash: hash(token) });
    response.clearCookie(cookieName, cookie).sendStatus(204);
  });

  const requireUser: RequestHandler = (request, response, next) => {
    const token = bearer(request);
    if (!token) throw new HttpError(401, 'Sign in to continue');

    try {
      const claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: 'queueforge' });
      response.locals.userId = objectId(typeof claims === 'object' ? claims.sub : undefined);
    } catch {
      throw new HttpError(401, 'Access token expired or invalid');
    }

    next();
  };

  return { router, requireUser };
}
