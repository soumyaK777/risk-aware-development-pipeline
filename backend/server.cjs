
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 5000;

const STATUS_FILE = '/app/status/pipeline-status.json';
const TOKEN_FILE = '/run/secrets/dashboard-api-token';

app.use(cors());
app.use(express.json({ limit: '20kb' }));

function readStatus() {
  try {
    if (!fs.existsSync(STATUS_FILE)) {
      return null;
    }

    const content = fs.readFileSync(STATUS_FILE, 'utf8').trim();
    return content ? JSON.parse(content) : null;
  } catch (error) {
    console.error('Could not read pipeline status:', error.message);
    return null;
  }
}

function authenticateJenkins(req, res, next) {
  try {
    const expectedToken = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    const receivedToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

    if (!expectedToken || !receivedToken) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const expected = Buffer.from(expectedToken);
    const received = Buffer.from(receivedToken);

    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    ) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    next();
  } catch (error) {
    console.error('Authentication error:', error.message);
    return res.status(500).json({ error: 'Authentication unavailable' });
  }
}

// Dashboard reads the latest actual Jenkins result.
app.get('/api/status', (req, res) => {
  const data = readStatus();

  if (!data) {
    return res.json({
      status: 'pending',
      risk_score: 0,
      gatekeeper_decision: 'PENDING',
      config_trigger: 'UNKNOWN',
      sync_time: new Date().toLocaleTimeString(),
      iso_timestamp: new Date().toISOString(),
      summary: 'Waiting for the first Jenkins pipeline result.',
      metrics: {
        sonarqube_blockers: null,
        trivy_cve_critical: null,
        test_coverage_pct: null,
        target_environment: 'Not reported'
      },
      logs: ['Waiting for Jenkins to publish a pipeline result.']
    });
  }

  return res.json({
    status: data.gatekeeper_decision === 'APPROVED' &&
      data.build_result === 'SUCCESS' ? 'safe' : 'danger',
    risk_score: data.gatekeeper_decision === 'APPROVED' ? 12 : 89,
    gatekeeper_decision: data.gatekeeper_decision,
    config_trigger: data.risk_level,
    sync_time: new Date(data.timestamp).toLocaleTimeString(),
    iso_timestamp: data.timestamp,
    summary: data.summary,
    metrics: {
      sonarqube_blockers: null,
      trivy_cve_critical: null,
      test_coverage_pct: null,
      target_environment: data.target_environment || 'Not reported'
    },
    build_number: data.build_number,
    build_result: data.build_result,
    logs: data.logs || []
  });
});

// Jenkins securely publishes the actual pipeline result.
app.post('/api/pipeline-result', authenticateJenkins, (req, res) => {
  try {
    const {
      risk_level,
      gatekeeper_decision,
      build_result,
      build_number,
      summary,
      logs,
      target_environment
    } = req.body;

    if (!['LOW', 'HIGH'].includes(risk_level)) {
      return res.status(400).json({ error: 'Invalid risk level' });
    }

    if (!['APPROVED', 'REJECTED', 'NOT_EVALUATED'].includes(gatekeeper_decision)) {
      return res.status(400).json({ error: 'Invalid Gatekeeper decision' });
    }

    if (!['SUCCESS', 'FAILURE', 'UNSTABLE', 'ABORTED'].includes(build_result)) {
      return res.status(400).json({ error: 'Invalid build result' });
    }

    const result = {
      risk_level,
      gatekeeper_decision,
      build_result,
      build_number: String(build_number || 'Unknown'),
      summary: String(summary || 'Jenkins pipeline completed.'),
      logs: Array.isArray(logs) ? logs.map(String).slice(0, 30) : [],
      target_environment: String(target_environment || 'Not reported'),
      timestamp: new Date().toISOString()
    };

    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    fs.writeFileSync(STATUS_FILE, JSON.stringify(result, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    });

    console.log('Jenkins result received:', result.gatekeeper_decision);

    return res.json({
      success: true,
      message: 'Pipeline result saved successfully.'
    });
  } catch (error) {
    console.error('Could not save Jenkins result:', error.message);
    return res.status(500).json({ error: 'Could not save pipeline result' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Risk-aware backend listening on port ${PORT}`);
});
