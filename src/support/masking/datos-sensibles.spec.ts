import { enmascararDatos, limpiarTexto } from './datos-sensibles';

const sin = { conDatosPersonales: false };
const con = { conDatosPersonales: true };

describe('enmascararDatos', () => {
  it('oculta teléfono, correo, documento y dirección en camelCase y snake_case', () => {
    expect(
      enmascararDatos(
        {
          full_name: 'Ana Gómez',
          phone_number: '+54 9 376 412-3456',
          phoneNumber: '3764123456',
          email: 'ana@gmail.com.ar',
          documentNumber: '30111222',
          address: 'Av. Mitre 1234, Posadas',
          postalCode: 'N3300',
          additional_instructions: 'portón verde, al lado del club',
          floor: '3',
        },
        sin,
      ),
    ).toEqual({
      full_name: 'Ana Gómez',
      phone_number: '****56',
      phoneNumber: '****56',
      email: 'a***@g***.com.ar',
      documentNumber: '****22',
      address: 'Av. Mitre ***, Posadas',
      postalCode: 'N***',
      additional_instructions: '****',
      floor: '****',
    });
  });

  it('redondea las coordenadas y conserva su tipo', () => {
    expect(
      enmascararDatos(
        {
          lat: -27.367123,
          longitude: '-55.896456',
          latLng: '-27.367123,-55.896456',
          location: { lat: -27.367123, lng: -55.896456 },
          encodedPolyline: '_p~iF~ps|U',
        },
        sin,
      ),
    ).toEqual({
      lat: -27.37,
      longitude: '-55.9',
      latLng: '-27.37,-55.9',
      location: { lat: -27.37, lng: -55.9 },
      encodedPolyline: null,
    });
  });

  it('con `personal_data` sale todo menos lo bancario y las credenciales', () => {
    const fila = {
      phone: '3764123456',
      notes: 'llamar al 3764123456',
      bankCbu: '0000003100010000000001',
      paymentAlias: 'ana.gomez.mp',
      accessToken: 'APP-123',
    };
    const salida = enmascararDatos(fila, con);
    expect(salida.phone).toBe('3764123456');
    expect(salida.notes).toBe('llamar al 3764123456');
    expect(salida.bankCbu).toBe('****0001');
    expect(salida.paymentAlias).toBe('****');
    expect(salida.accessToken).toBe('****');
  });

  it('en la auditoría decide el nombre del campo, no la clave del valor', () => {
    const salida = enmascararDatos(
      {
        details: [
          { field: 'phoneNumber', oldValue: null, newValue: '3764123456' },
          { field: 'email', oldValue: 'false', newValue: 'true' },
          { field: 'totalAmount', oldValue: '1250000.00', newValue: '0' },
          {
            field: 'payload',
            oldValue: null,
            newValue: '{"email":"ana@gmail.com","total":1250000}',
          },
        ],
        changes: { phone: { from: '3764123456', to: '3764000000' } },
      },
      sin,
    );
    expect(salida.details[0]?.newValue).toBe('****56');
    expect(salida.details[1]?.newValue).toBe('true');
    expect(salida.details[2]?.oldValue).toBe('1250000.00');
    expect(salida.details[3]?.newValue).toBe(
      '{"email":"a***@g***.com","total":1250000}',
    );
    expect(salida.changes).toEqual({ phone: { from: '****56', to: '****00' } });
  });

  it('no toca los datos de la empresa ni la ubicación de sus depósitos', () => {
    const empresa = { legal_name: 'Gas SA', phone: '3764123456' };
    const deposito = { warehouseId: 'w', locationId: 'l', address: 'Ruta 12' };
    const hoja = { warehouse: { lat: -27.367123, lng: -55.896456 } };
    expect(enmascararDatos(empresa, sin)).toEqual(empresa);
    expect(enmascararDatos(deposito, sin)).toEqual(deposito);
    expect(enmascararDatos(hoja, sin)).toEqual(hoja);
  });

  it('no oculta la cuenta de quien mira', () => {
    const yo = { user_id: 'yo', email: 'yo@splg.com' };
    const otro = { user_id: 'otro', email: 'otro@splg.com' };
    const salida = enmascararDatos([yo, otro], { ...sin, userIdPropio: 'yo' });
    expect(salida[0]?.email).toBe('yo@splg.com');
    expect(salida[1]?.email).toBe('o***@s***.com');
  });

  it('copia sin tocar el original, conserva el prototipo y aguanta ciclos', () => {
    class Cliente {
      phone = '3764123456';
      alta = new Date(0);
      pedido?: { cliente: Cliente };
      get etiqueta() {
        return `Tel. ${this.phone}`;
      }
    }
    const cliente = new Cliente();
    cliente.pedido = { cliente };
    const salida = enmascararDatos(cliente, sin);
    expect(cliente.phone).toBe('3764123456');
    expect(salida.etiqueta).toBe('Tel. ****56');
    expect(salida.alta).toEqual(new Date(0));
    expect(salida.pedido?.cliente).toBe(salida);
  });

  it('deja pasar archivos, vacíos y primitivos', () => {
    const archivo = Buffer.from('x');
    expect(enmascararDatos(archivo, sin)).toBe(archivo);
    expect(enmascararDatos(null, sin)).toBeNull();
    expect(enmascararDatos(undefined, sin)).toBeUndefined();
    expect(enmascararDatos({ phone: null, email: '' }, sin)).toEqual({
      phone: null,
      email: '',
    });
  });
});

describe('limpiarTexto', () => {
  it('tapa correos, teléfonos y CBU', () => {
    expect(limpiarTexto('Avisar a ana@gmail.com o al +54 9 376 412-3456')).toBe(
      'Avisar a a***@g***.com o al ****56',
    );
    expect(limpiarTexto('tel-3764123456')).toBe('tel-****56');
  });

  it('respeta ids, fechas, importes y códigos', () => {
    const texto =
      'Pedido 0114a3eb-a5e8-438e-893e-876eda58dbb4 del 2026-12-12T10:30:00Z por $ 1.250.000,50 (HR-20261212-0001)';
    expect(limpiarTexto(texto)).toBe(texto);
  });
});
