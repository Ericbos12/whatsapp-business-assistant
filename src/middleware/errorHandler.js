const { logger } = require('../utils/logger');
const { getEnv } = require('../config/env');

function notFoundHandler(req, res) {
  res.status(404).json({ error: 'Not found', path: req.originalUrl });
}

function errorHandler(err, req, res, _next) {
  const env = getEnv();
  const status = err.statusCode || err.status || 500;

  logger.error(
    {
      err: { message: err.message, stack: err.stack, code: err.code },
      method: req.method,
      path: req.originalUrl,
      status
    },
    'Unhandled HTTP error'
  );

  if (res.headersSent) return;

  res.status(status).json({
    error: status >= 500 && env.nodeEnv === 'production' ? 'Internal server error' : err.message
  });
}

module.exports = {
  notFoundHandler,
  errorHandler
};
