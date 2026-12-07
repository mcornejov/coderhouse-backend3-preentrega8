import { SHUTDOWN } from '../constants/index.js';

/**
 * Prepara el cierre ordenado del servidor: deja de aceptar conexiones, espera a que terminen las
 * peticiones en curso y cierra la conexión a MongoDB. El proceso termina por sí solo cuando no
 * queda nada abierto, de modo que el registro alcanza a escribirse.
 *
 * Si las peticiones no terminan dentro del plazo, se cortan sus conexiones; y si aun así el
 * proceso sigue en pie, se termina a la fuerza con `exit`.
 *
 * @param {object} dependencias
 * @param {import('node:http').Server} dependencias.server servidor que está escuchando
 * @param {() => Promise<void>} dependencias.disconnectDB
 * @param {object} dependencias.logger
 * @param {number} [dependencias.timeoutMs] plazo para las peticiones en curso
 * @param {number} [dependencias.forcedExitDelayMs] espera adicional antes de forzar la salida
 * @param {(code: number) => void} [dependencias.exit]
 * @param {(code: number) => void} [dependencias.setExitCode]
 * @returns {(motivo: string, exitCode?: number) => Promise<void>} función de cierre; solo la
 *   primera llamada tiene efecto
 */
export function createShutdown({
  server,
  disconnectDB,
  logger,
  timeoutMs = SHUTDOWN.REQUESTS_TIMEOUT_MS,
  forcedExitDelayMs = SHUTDOWN.FORCED_EXIT_DELAY_MS,
  exit = (code) => process.exit(code),
  setExitCode = (code) => {
    process.exitCode = code;
  },
}) {
  let closing = false;

  return async function shutdown(motivo, exitCode = 0) {
    if (closing) return;
    closing = true;

    let codigo = exitCode;
    logger.info(`${motivo}: cerrando el servidor`);

    // Los temporizadores no retienen al proceso: si todo cierra antes, nunca se ejecutan
    const plazo = setTimeout(() => {
      codigo = 1;
      logger.error(`Las peticiones en curso no terminaron en ${timeoutMs} ms: se cortan sus conexiones`);
      server.closeAllConnections();
      setTimeout(() => exit(1), forcedExitDelayMs).unref();
    }, timeoutMs);
    plazo.unref();

    try {
      // close() deja de aceptar conexiones y avisa cuando terminó la última petición en curso
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await disconnectDB();
      logger.info('Servidor cerrado');
    } catch (error) {
      codigo = 1;
      logger.error({ message: `El cierre del servidor falló: ${error?.message}`, stack: error?.stack });
    } finally {
      clearTimeout(plazo);
      setExitCode(codigo);
    }
  };
}
