import {
  esAliasValido,
  esCbuValido,
  modoDePago,
  problemaDeLaTransferencia,
} from './insurer-payment';

const CBU = '0170099220000067797370';
const vacio = {
  paymentUrl: null,
  paymentAlias: null,
  paymentCbu: null,
  paymentHolder: null,
};

describe('datos de pago de la aseguradora', () => {
  describe('esCbuValido', () => {
    it('acepta un CBU con los dos verificadores bien', () => {
      expect(esCbuValido(CBU)).toBe(true);
    });
    it.each([
      ['el primer verificador mal', '0170099320000067797370'],
      ['el segundo verificador mal', '0170099220000067797371'],
      ['21 dígitos', '017009922000006779737'],
      ['con letras', '017009922000006779737A'],
      ['con guiones', '01700992-20000067797370'],
    ])('rechaza un CBU con %s', (_c, cbu) => {
      expect(esCbuValido(cbu)).toBe(false);
    });
  });

  describe('esAliasValido', () => {
    it.each(['seguros.rivadavia', 'ABC-123', 'a1b2c3'])('acepta %s', (a) =>
      expect(esAliasValido(a)).toBe(true),
    );
    it.each(['corto', 'con espacio', 'a'.repeat(21), 'ñandú.pagos'])(
      'rechaza %s',
      (a) => expect(esAliasValido(a)).toBe(false),
    );
  });

  describe('problemaDeLaTransferencia', () => {
    it('sin datos de transferencia no hay problema', () => {
      expect(problemaDeLaTransferencia(vacio)).toBeNull();
    });
    it('alias con titular está bien', () => {
      expect(
        problemaDeLaTransferencia({
          ...vacio,
          paymentAlias: 'seguros.rivadavia',
          paymentHolder: 'Seguros Rivadavia S.A.',
        }),
      ).toBeNull();
    });
    it('un alias o CBU sin titular se rechaza', () => {
      expect(problemaDeLaTransferencia({ ...vacio, paymentCbu: CBU })).toMatch(
        /^Titular/,
      );
      expect(
        problemaDeLaTransferencia({
          ...vacio,
          paymentAlias: 'seguros.rivadavia',
          paymentHolder: '   ',
        }),
      ).toMatch(/^Titular/);
    });
    it('un titular suelto se rechaza', () => {
      expect(
        problemaDeLaTransferencia({ ...vacio, paymentHolder: 'Alguien' }),
      ).toMatch(/^Titular/);
    });
    it('un alias o CBU mal formado se rechaza', () => {
      expect(
        problemaDeLaTransferencia({
          ...vacio,
          paymentAlias: 'x',
          paymentHolder: 'T',
        }),
      ).toMatch(/^Alias/);
      expect(
        problemaDeLaTransferencia({
          ...vacio,
          paymentCbu: '0170099220000067797371',
          paymentHolder: 'T',
        }),
      ).toMatch(/^CBU/);
    });
  });

  describe('modoDePago', () => {
    it('sólo enlace', () => {
      expect(modoDePago({ ...vacio, paymentUrl: 'https://p.test' })).toBe(
        'link',
      );
    });
    it('sin enlace pero con alias o CBU, transferencia', () => {
      expect(modoDePago({ ...vacio, paymentAlias: 'seguros.rivadavia' })).toBe(
        'transfer',
      );
      expect(modoDePago({ ...vacio, paymentCbu: CBU })).toBe('transfer');
    });
    it('enlace y transferencia, los dos', () => {
      expect(
        modoDePago({ ...vacio, paymentUrl: 'https://p.test', paymentCbu: CBU }),
      ).toBe('both');
    });
    it('nada cargado', () => {
      expect(modoDePago(vacio)).toBe('none');
    });
  });
});
