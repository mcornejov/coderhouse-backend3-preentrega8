import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import { config, connectDB, disconnectDB } from '../src/config/index.js';
import { expectError } from './helpers/api.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('Health check (GET /health)', () => {
  it('responde 200 con el estado de la API: entorno, uptime, timestamp y base de datos', async () => {
    const antes = Date.now();
    const response = await request(app).get('/health');

    expect(response.status).to.equal(200);
    expect(response.body).to.have.all.keys('status', 'payload');
    expect(response.body.status).to.equal('success');

    const { payload } = response.body;
    expect(payload).to.have.all.keys('environment', 'uptime', 'timestamp', 'database');
    expect(payload.environment).to.equal('test');
    expect(payload.database).to.equal('connected');
    expect(payload.uptime).to.be.a('number').that.is.at.least(0);
    expect(Number.isInteger(payload.uptime)).to.equal(true);
    expect(payload.timestamp).to.match(ISO_DATE);
    expect(new Date(payload.timestamp).getTime()).to.be.within(antes, Date.now());
  });

  it('no expone información sensible: ni variables de entorno, ni credenciales, ni rutas', async () => {
    const response = await request(app).get('/health');
    const texto = JSON.stringify(response.body) + JSON.stringify(response.headers);

    for (const dato of [config.jwtSecret, config.mongoUri, config.uploadsDir, process.cwd(), process.version]) {
      expect(texto, dato).to.not.include(dato);
    }
  });

  it('responde 503 SERVICE_UNAVAILABLE cuando no hay conexión con la base de datos', async () => {
    await disconnectDB();
    let response;
    try {
      response = await request(app).get('/health');
    } finally {
      await connectDB();
    }

    expectError(response, 503, 'SERVICE_UNAVAILABLE');
    expect((await request(app).get('/health')).status, 'tras reconectar').to.equal(200);
  });

  it('solo admite GET: otro método termina en el 404 común', async () => {
    expectError(await request(app).post('/health'), 404, 'ROUTE_NOT_FOUND');
  });
});
