/** Argumentos con que se llamó a un mock de Jest, con tipo, para los specs. */
export function llamada(mock: jest.Mock, indice = 0): unknown[] {
  return (mock.mock.calls as unknown[][])[indice];
}

/** Todas las llamadas de un mock, con tipo. */
export function llamadas(mock: jest.Mock): unknown[][] {
  return mock.mock.calls as unknown[][];
}
