const express = require('express');
const cors = require('cors');
const https = require('https');
const http = require('http');
const dns = require('dns').promises;

const app = express();
const PORT = process.env.PORT || 8080;

app.use(cors());

// Servicios fijos para tu dashboard de estado
const MONITORED_SERVICES = [
    { name: 'Portfolio (GitHub Pages)', url: 'https://germanegoncalves-afk.github.io/portfolio/' },
    { name: 'Norte Dental (Chatbot)', url: 'https://business-bot-demo.vercel.app/' },
    { name: 'Azure Portal', url: 'https://portal.azure.com' }
];

async function diagnoseUrl(rawUrl) {
    const formattedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const parsed = new URL(formattedUrl);
    const start = Date.now();

    let ip = null;
    try {
        const lookup = await dns.lookup(parsed.hostname);
        ip = lookup.address;
    } catch {
        return { url: formattedUrl, up: false, error: 'DNS resolution failed' };
    }

    return new Promise((resolve) => {
        const client = parsed.protocol === 'https:' ? https : http;
        const req = client.get(
            formattedUrl,
            { timeout: 5000, headers: { 'User-Agent': 'Azure-Status-Monitor/1.0' } },
            (res) => {
                const latencyMs = Date.now() - start;
                let ssl = null;

                if (parsed.protocol === 'https:' && res.socket.getPeerCertificate) {
                    const cert = res.socket.getPeerCertificate();
                    if (cert && cert.valid_to) {
                        const validTo = new Date(cert.valid_to);
                        const daysRemaining = Math.floor((validTo - Date.now()) / (1000 * 60 * 60 * 24));
                        ssl = {
                            issuer: cert.issuer?.O || cert.issuer?.CN || 'Unknown',
                            validTo: validTo.toISOString().split('T')[0],
                            daysRemaining
                        };
                    }
                }

                res.resume(); // Descarta el body para ahorrar memoria y red
                resolve({
                    url: formattedUrl,
                    up: res.statusCode >= 200 && res.statusCode < 400,
                    statusCode: res.statusCode,
                    latencyMs,
                    ip,
                    ssl
                });
            }
        );

        req.on('timeout', () => {
            req.destroy();
            resolve({ url: formattedUrl, up: false, error: 'Request timeout (5s)', ip });
        });

        req.on('error', (err) => {
            resolve({ url: formattedUrl, up: false, error: err.message, ip });
        });
    });
}

// Health probe para Azure Container Apps
app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
});

// Estado de tus servicios fijos
app.get('/api/status', async (req, res) => {
    const results = await Promise.all(
        MONITORED_SERVICES.map(async (svc) => ({
            name: svc.name,
            ...(await diagnoseUrl(svc.url))
        }))
    );
    res.json({ checkedAt: new Date().toISOString(), services: results });
});

// Diagnóstico interactivo bajo demanda
app.get('/api/diagnose', async (req, res) => {
    const { url } = req.query;
    if (!url) {
        return res.status(400).json({ error: 'Falta el parámetro ?url=' });
    }

    try {
        const result = await diagnoseUrl(url);
        // Log estructurado para consultas KQL en Log Analytics
        console.log(JSON.stringify({
            event: 'diagnostic_check',
            target: result.url,
            up: result.up,
            statusCode: result.statusCode || 0,
            latencyMs: result.latencyMs || 0
        }));
        res.json(result);
    } catch {
        res.status(400).json({ error: 'URL inválida' });
    }
});

app.listen(PORT, () => {
    console.log(JSON.stringify({ event: 'server_started', port: PORT }));
});