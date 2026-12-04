import { getApp } from '../server/app.js';
import { restoreRewrittenRequest } from '../server/vercel-rewrite.js';

export const maxDuration = 300;

async function dispatch(request) {
  try {
    const app = await getApp();
    return await app.fetch(restoreRewrittenRequest(request));
  } catch (error) {
    console.error('[mutualhouse-api]', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const PATCH = dispatch;
export const DELETE = dispatch;
export const OPTIONS = dispatch;
export const HEAD = dispatch;
