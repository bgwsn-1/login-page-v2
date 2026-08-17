import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
const app = express();
const PORT = 3000;
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cors());
const limiter = rateLimit({
  windowMs: 60_000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false, xForwardedForHeader: false },
});
app.use(limiter);
app.use(express.static(path.join(process.cwd(), 'public')));
app.use((req: Request, _res: Response, next: NextFunction) => {
  const clientIp =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.headers['x-real-ip'] ||
    req.socket.remoteAddress ||
    'unknown';

  console.log(
    `[REQ] ${req.method} ${req.path} → ${clientIp} | ${_res.statusCode}`,
  );
  next();
});

// @note root endpoint
app.get('/', (_req: Request, res: Response) => {
  res.send('Hello, world!');
});

/**
 * @note dashboard endpoint - serves login HTML page with client data
 * @param req - express request with optional body data
 * @param res - express response
 */
app.all('/player/login/dashboard', async (req: Request, res: Response) => {
  const body = req.body;
  let clientData = '';

  // @note body comes as { "key1|val1\nkey2|val2\n...": "" }
  // @note the actual data is in the first key, pipe-delimited with \n separators
  if (body && typeof body === 'object' && Object.keys(body).length > 0) {
    clientData = Object.keys(body)[0];
  }

  // @note convert clientData to base64 string without JSON quotes
  const encodedClientData = Buffer.from(clientData).toString('base64');

  // @note read dashboard template and replace placeholder
  const templatePath = path.join(process.cwd(), 'template', 'dashboard.html');

  const templateContent = fs.readFileSync(templatePath, 'utf-8');
  const htmlContent = templateContent.split('{{ data }}').join(encodedClientData);

  res.setHeader('Content-Type', 'text/html');
  res.send(htmlContent);
});

/**
 * @note API to list active servers for frontend selector - dynamically synced with fabula.biz.id & HostPanel
 */
const SYNC_ENDPOINTS = [
  process.env.HOST_PANEL_URL ? `${process.env.HOST_PANEL_URL.replace(/\/$/, '')}/api/public/servers` : null,
  'https://fabula.biz.id/api/public/servers',
  'http://fabula.biz.id/api/public/servers',
  'http://127.0.0.1:8080/api/public/servers'
].filter(Boolean) as string[];

app.get('/api/servers', async (_req: Request, res: Response) => {
  for (const endpoint of SYNC_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2500);
      const hostPanelRes = await fetch(endpoint, {
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (hostPanelRes.ok) {
        const data = await hostPanelRes.json() as { status?: string, servers?: Array<{ id: string, name: string, port: number, status: string }> };
        if (data && Array.isArray(data.servers) && data.servers.length > 0) {
          return res.json({ status: 'success', servers: data.servers });
        }
      }
    } catch (err) {
      // Try next endpoint in list
    }
  }

  const defaultServers = [
    { id: 'main', name: 'Main Instance', port: 17092 }
  ];
  res.json({ status: 'success', servers: defaultServers });
});

/**
 * @note validate login endpoint - validates GrowID credentials
 * @param req - express request with growId, password, serverName, _token
 * @param res - express response with token
 */
app.all(
  '/player/growid/login/validate',
  async (req: Request, res: Response) => {
    try {
      const formData = req.body as Record<string, string>;
      const _token = formData._token;
      const growId = formData.growId || '';
      const password = formData.password || '';
      const serverName = (formData.serverName || formData.server || '').trim();
      const email = formData.email;

      let payload = `_token=${_token}&growId=${growId}&password=${password}`;
      if (serverName) {
        payload += `&serverName=${serverName}`;
      }

      let token = '';
      if (email) {
        payload += `&email=${email}&reg=1`;
      } else {
        payload += `&reg=0`;
      }
      token = Buffer.from(payload).toString('base64');

      console.log(`[LOGIN] User [${growId}] requested server [${serverName || 'Default/Auto'}]`);

      res.send(
        JSON.stringify({
          status: 'success',
          message: 'Account Validated.',
          token,
          url: '',
          accountType: 'growtopia',
        }),
      );
    } catch (error) {
      console.log(`[ERROR]: ${error}`);
      res.status(500).json({
        status: 'error',
        message: 'Internal Server Error',
      });
    }
  },
);

/**
 * @note first checktoken endpoint - redirects to validate endpoint
 * @param req - express request with refreshToken and clientData
 * @param res - express response with updated token
 */
app.all('/player/growid/checktoken', async (_req: Request, res: Response) => {
  return res.redirect(307, '/player/growid/validate/checktoken');
});

/**
 * @note second checktoken endpoint - validates token and returns updated token
 * @param req - express request with refreshToken and clientData
 * @param res - express response with updated token
 */
app.all(
  '/player/growid/validate/checktoken',
  async (req: Request, res: Response) => {
    try {
      let refreshToken: string | undefined;
      let clientData: string | undefined;
      let source = 'empty';
      const contentType = req.headers['content-type'] || '';

      if (typeof req.body === 'object' && req.body !== null) {
        const formData = req.body as Record<string, string>;

        if ('refreshToken' in formData || 'clientData' in formData) {
          refreshToken = formData.refreshToken;
          clientData = formData.clientData;
          source = contentType.includes('application/json')
            ? 'json/object'
            : 'form-urlencoded';
        } else if (Object.keys(formData).length === 1) {
          const rawPayload = Object.keys(formData)[0];
          const params = new URLSearchParams(rawPayload);
          refreshToken = params.get('refreshToken') || undefined;
          clientData = params.get('clientData') || undefined;
          if (refreshToken || clientData) {
            source = 'single-key-form-payload';
          }
        }
      } else if (typeof req.body === 'string' && req.body.length > 0) {
        const params = new URLSearchParams(req.body);
        refreshToken = params.get('refreshToken') || undefined;
        clientData = params.get('clientData') || undefined;
        source = 'string/body-parser';
      }

      if (
        (!refreshToken || !clientData) &&
        req.readable &&
        !req.readableEnded
      ) {
        const rawBody = await new Promise<string>((resolve, reject) => {
          let rawPayload = '';

          req.on('data', (chunk: Buffer | string) => {
            rawPayload += chunk.toString();
          });
          req.on('end', () => resolve(rawPayload));
          req.on('error', reject);
        });

        if (rawBody) {
          const params = new URLSearchParams(rawBody);
          refreshToken = params.get('refreshToken') || refreshToken;
          clientData = params.get('clientData') || clientData;
          if (refreshToken || clientData) {
            source = 'raw-stream';
          }
        }
      }

      console.log(`[CHECKTOKEN] Parsed as ${source}`);

      if (!refreshToken || !clientData) {
        console.log(`[ERROR]: Missing refreshToken or clientData`);
        res.status(200).json({
          status: 'error',
          message: 'Missing refreshToken or clientData',
        });
        return;
      }

      let decodedRefreshToken = Buffer.from(refreshToken, 'base64').toString(
        'utf-8',
      );

      // @note remove &reg=0/1 from decodedRefreshToken if available
      if (decodedRefreshToken.includes('&reg=0')) {
        decodedRefreshToken = decodedRefreshToken.replace('&reg=0', '');
      } else if (decodedRefreshToken.includes('&reg=1')) {
        decodedRefreshToken = decodedRefreshToken.replace('&reg=1', '');
      }

      let updatedRefreshToken = decodedRefreshToken.replace(
        /(_token=)[^&]*/,
        `$1${Buffer.from(clientData).toString('base64')}`,
      );

      // Extract client credentials if player registered an account in-game
      const parseClientVal = (data: string, key: string): string => {
        if (!data) return '';
        const pipeMatch = data.match(new RegExp(`(?:^|\\n)${key}\\|([^\\n\\r\\t]*)`));
        if (pipeMatch && pipeMatch[1]) return pipeMatch[1].trim();
        const eqMatch = data.match(new RegExp(`(?:^|[&?])${key}=([^&\\n\\r\\t]*)`));
        if (eqMatch && eqMatch[1]) return eqMatch[1].trim();
        return '';
      };

      const cdTankName = parseClientVal(clientData, 'tankIDName') || parseClientVal(clientData, 'growId') || parseClientVal(clientData, 'requestedName');
      const cdTankPass = parseClientVal(clientData, 'tankIDPass') || parseClientVal(clientData, 'password');

      if (cdTankName && cdTankName !== 'net' && cdTankPass) {
        if (updatedRefreshToken.includes('growId=')) {
          updatedRefreshToken = updatedRefreshToken.replace(/(growId=)[^&]*/, `$1${cdTankName}`);
        } else {
          updatedRefreshToken += `&growId=${cdTankName}`;
        }
        if (updatedRefreshToken.includes('password=')) {
          updatedRefreshToken = updatedRefreshToken.replace(/(password=)[^&]*/, `$1${cdTankPass}`);
        } else {
          updatedRefreshToken += `&password=${cdTankPass}`;
        }
      }

      // @note always append reg=0 to ensure the game server recognizes it as a login request
      if (!updatedRefreshToken.includes('&reg=')) {
        updatedRefreshToken += '&reg=0';
      }

      const token = Buffer.from(updatedRefreshToken).toString('base64');

      res.send(
        JSON.stringify({
          status: 'success',
          message: 'Account Validated.',
          token,
          url: '',
          accountType: 'growtopia',
          accountAge: 2,
        }),
      );
    } catch (error) {
      console.log(`[ERROR]: ${error}`);
      res.status(200).json({
        status: 'error',
        message: 'Internal Server Error',
      });
    }
  },
);

app.listen(PORT, () => {
  console.log(`[SERVER] Running on http://localhost:${PORT}`);
});

export default app;
