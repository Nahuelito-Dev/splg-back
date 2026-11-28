const modulosPesados = ['exceljs', 'pdfkit', '@anthropic-ai/sdk'] as const;

const consumidores = [
  './exports/writers/xlsx-export.writer',
  './pdf/pdf-builder',
  './assistant-ai/consulta-al-modelo',
  './document-reader/claude-document-reader',
  './document-reader/document-reader.module',
  './import/import-template.service',
  './import/parsing/lector-de-tabla',
] as const;

describe('carga diferida de dependencias pesadas', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('importar los módulos consumidores no carga exceljs, pdfkit ni el SDK de Anthropic', () => {
    jest.resetModules();
    const cargas: string[] = [];
    // Un import de valor de cualquiera de los tres paquetes pasa por el
    // registro de Jest y revienta acá.
    for (const modulo of modulosPesados) {
      jest.doMock(modulo, () => {
        throw new Error(`${modulo} se cargó al importar`);
      });
    }
    // Y una carga diferida que se dispare al importar queda anotada.
    jest.doMock('./carga-diferida', () => ({
      crearCargadorDiferido: (modulo: string) => (): Promise<never> => {
        cargas.push(modulo);
        return Promise.reject(new Error(`${modulo} se pidió al importar`));
      },
      crearCargadorPerezoso: (modulo: string) => (): never => {
        cargas.push(modulo);
        throw new Error(`${modulo} se pidió al importar`);
      },
    }));

    for (const consumidor of consumidores) {
      expect(() => {
        jest.requireActual<object>(consumidor);
      }).not.toThrow();
    }
    expect(cargas).toEqual([]);
  });
});
