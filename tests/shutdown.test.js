import { expect } from 'chai';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { startServer, waitFor } from './helpers/server.js';
import { validProduct } from './helpers/data.js';

const THROW_ON_SIGNAL = fileURLToPath(new URL('./fixtures/throw-on-signal.mjs', import.meta.url));

// Las señales de POSIX no existen en Windows: allí el proceso termina sin pasar por el cierre
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('Cierre ordenado con el servidor real', function () {
  this.timeout(20000);

  for (const signal of ['SIGTERM', 'SIGINT']) {
    it(`con ${signal} cierra el servidor y la conexión a MongoDB, y termina con código 0`, async () => {
      const servidor = await startServer({ NODE_ENV: 'production' });

      try {
        expect((await fetch(`${servidor.base}/health`)).status).to.equal(200);

        servidor.signal(signal);

        expect(await servidor.exited).to.equal(0);
        expect(servidor.stdout()).to.match(new RegExp(` \\[info\\] {4}Señal ${signal} recibida: cerrando el servidor`));
        expect(servidor.stdout()).to.match(/ \[info\] {4}Servidor cerrado\n$/);
        // El cierre es deliberado: no se informa como una pérdida de conexión ni deja errores
        expect(servidor.stdout() + servidor.stderr()).to.not.include('Conexión a MongoDB perdida');
        expect(servidor.stderr()).to.equal('');
        await fetch(`${servidor.base}/health`).then(
          () => expect.fail('el servidor siguió respondiendo después del cierre'),
          (error) => expect(error).to.be.an.instanceOf(TypeError),
        );
      } finally {
        await servidor.stop();
      }
    });
  }

  it('una petición que estaba en curso al llegar SIGTERM se responde antes de cerrar', async () => {
    const servidor = await startServer({ NODE_ENV: 'development' });
    const cuerpo = JSON.stringify(validProduct({ name: 'Caja recibida durante el cierre' }));
    const mitad = Math.floor(cuerpo.length / 2);
    let respuesta = '';

    const socket = net.connect(servidor.port, '127.0.0.1');
    socket.on('data', (chunk) => { respuesta += chunk; });

    try {
      await new Promise((resolve) => socket.once('connect', resolve));
      // La petición queda a medio enviar: el servidor ya la está atendiendo cuando llega la señal
      socket.write(
        'POST /api/products HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n' +
          `Content-Length: ${Buffer.byteLength(cuerpo)}\r\nConnection: close\r\n\r\n${cuerpo.slice(0, mitad)}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));

      servidor.signal('SIGTERM');
      expect(await waitFor(() => servidor.stdout().includes('cerrando el servidor'))).to.equal(true);
      socket.write(cuerpo.slice(mitad));

      expect(await servidor.exited).to.equal(0);
      expect(respuesta).to.match(/^HTTP\/1\.1 201 Created/);
      expect(respuesta).to.include('"name":"Caja recibida durante el cierre"');
      expect(servidor.stdout().indexOf('POST /api/products 201')).to.be.below(servidor.stdout().indexOf('Servidor cerrado'));
    } finally {
      socket.destroy();
      await servidor.stop();
    }
  });

  it('un error no controlado se registra como fatal, con su traza, y el proceso termina con código 1', async () => {
    const servidor = await startServer({ NODE_ENV: 'production' }, { nodeArgs: ['--import', THROW_ON_SIGNAL] });

    try {
      servidor.signal('SIGUSR2');

      expect(await servidor.exited).to.equal(1);
      expect(servidor.stderr()).to.match(/ \[fatal\] {3}Error no controlado: falla de prueba no controlada\nError: falla de prueba no controlada\n {4}at /);
      expect(servidor.stdout()).to.match(/ \[info\] {4}Error no controlado: cerrando el servidor/);
      expect(servidor.stdout()).to.match(/ \[info\] {4}Servidor cerrado\n$/);
    } finally {
      await servidor.stop();
    }
  });
});
