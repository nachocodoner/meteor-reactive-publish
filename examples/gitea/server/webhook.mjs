import { createHmac, timingSafeEqual } from 'node:crypto';

// The signed body selects a repository. The public REST API supplies all rows.
export function issueWebhook(repository, secret, changed) {
  if (!secret)
    throw new Error('Missing Gitea webhook secret. Run npm run setup.');
  return async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    const signature = req.get('X-Gitea-Signature') || '';
    const digest = createHmac('sha256', secret).update(req.body).digest();
    if (
      !/^[0-9a-f]{64}$/.test(signature) ||
      !timingSafeEqual(digest, Buffer.from(signature, 'hex'))
    ) {
      return res.sendStatus(401);
    }
    let payload;
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.sendStatus(400);
    }
    if (
      req.get('X-Gitea-Event') === 'issues' &&
      payload?.repository?.full_name === repository
    ) {
      await changed();
    }
    return res.sendStatus(204);
  };
}
