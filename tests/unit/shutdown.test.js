import { expect } from 'chai';
import { createShutdown } from '../../src/utils/shutdown.js';
import { SHUTDOWN } from '../../src/constants/index.js';

/** Servidor simulado: `close` termina cuando el test llama a `terminarPeticiones`. */
function fakeServer({ error } = {}) {
  const llamadas = [];
  let avisar;
  return {
    llamadas,
    close(callback) {
      llamadas.push('close');
      avisar = () => callback(error);
    },
    closeAllConnections() {
      llamadas.push('closeAllConnections');
      avisar?.();
    },
    terminarPeticiones: () => avisar(),
  };
}

function fakeLogger() {
  const lineas = [];
  const registrar = (nivel) => (entrada) => lineas.push(`${nivel}: ${entrada?.message ?? entrada}`);
  return { lineas, info: registrar('info'), error: registrar('error'), fatal: registrar('fatal') };
}

function preparar(opciones = {}) {
  const server = opciones.server ?? fakeServer();
  const logger = fakeLogger();
  const eventos = [];
  const shutdown = createShutdown({
    server,
    logger,
    disconnectDB: opciones.disconnectDB ?? (async () => { eventos.push('disconnectDB'); }),
    timeoutMs: opciones.timeoutMs ?? 5000,
    forcedExitDelayMs: opciones.forcedExitDelayMs ?? 5000,
    exit: (codigo) => eventos.push(`exit ${codigo}`),
    setExitCode: (codigo) => eventos.push(`exitCode ${codigo}`),
  });
  return { server, logger, eventos, shutdown };
}

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Cierre ordenado del servidor (utils/shutdown.js)', () => {
  it('los plazos caben en los 10 segundos que espera docker stop', () => {
    expect(SHUTDOWN.REQUESTS_TIMEOUT_MS + SHUTDOWN.FORCED_EXIT_DELAY_MS).to.be.below(10000);
  });

  it('deja de aceptar conexiones, espera las peticiones en curso y recién entonces cierra la base', async () => {
    const { server, logger, eventos, shutdown } = preparar();

    const cierre = shutdown('Señal SIGTERM recibida');
    await esperar(10);
    expect(server.llamadas).to.deep.equal(['close']);
    expect(eventos).to.deep.equal([]);

    server.terminarPeticiones();
    await cierre;

    expect(eventos).to.deep.equal(['disconnectDB', 'exitCode 0']);
    expect(logger.lineas).to.deep.equal(['info: Señal SIGTERM recibida: cerrando el servidor', 'info: Servidor cerrado']);
  });

  it('una segunda llamada no repite el cierre', async () => {
    const { server, eventos, shutdown } = preparar();

    const cierre = shutdown('Señal SIGINT recibida');
    await shutdown('Señal SIGINT recibida');
    server.terminarPeticiones();
    await cierre;

    expect(server.llamadas).to.deep.equal(['close']);
    expect(eventos).to.deep.equal(['disconnectDB', 'exitCode 0']);
  });

  it('termina con el código indicado cuando el cierre lo provocó un error', async () => {
    const { server, eventos, shutdown } = preparar();

    const cierre = shutdown('Error no controlado', 1);
    server.terminarPeticiones();
    await cierre;

    expect(eventos).to.deep.equal(['disconnectDB', 'exitCode 1']);
  });

  it('si las peticiones no terminan en el plazo, corta sus conexiones y termina con código 1', async () => {
    const { server, logger, eventos, shutdown } = preparar({ timeoutMs: 20 });

    await shutdown('Señal SIGTERM recibida');

    expect(server.llamadas).to.deep.equal(['close', 'closeAllConnections']);
    expect(eventos).to.deep.equal(['disconnectDB', 'exitCode 1']);
    expect(logger.lineas[1]).to.equal('error: Las peticiones en curso no terminaron en 20 ms: se cortan sus conexiones');
  });

  it('si después de cortar las conexiones el proceso sigue en pie, fuerza la salida', async () => {
    const { eventos, shutdown } = preparar({ timeoutMs: 10, forcedExitDelayMs: 10 });

    await shutdown('Señal SIGTERM recibida');
    await esperar(40);

    expect(eventos).to.deep.equal(['disconnectDB', 'exitCode 1', 'exit 1']);
  });

  it('si falla el cierre de la base de datos lo registra y termina con código 1', async () => {
    const { server, logger, eventos, shutdown } = preparar({
      disconnectDB: async () => {
        throw new Error('sin respuesta');
      },
    });

    const cierre = shutdown('Señal SIGTERM recibida');
    server.terminarPeticiones();
    await cierre;

    expect(eventos).to.deep.equal(['exitCode 1']);
    expect(logger.lineas.at(-1)).to.equal('error: El cierre del servidor falló: sin respuesta');
  });
});
