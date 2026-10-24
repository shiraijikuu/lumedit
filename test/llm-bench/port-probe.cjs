// 临时：用 socket 直连判定端口是否监听（不能用 curl，本机 curl 走代理会假阳性）
const net = require('net');

function probe(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => {
      s.destroy();
      resolve('OPEN');
    });
    s.on('error', () => resolve('CLOSED'));
    setTimeout(() => {
      s.destroy();
      resolve('TIMEOUT');
    }, 2000);
  });
}

(async () => {
  console.log('9223  =', await probe(9223));
  console.log('17821 =', await probe(17821));
})();
