import { leerConfiguracionDeLeads } from './leads.config';

describe('leerConfiguracionDeLeads', () => {
  it('sin variables no hay secreto ni casillas', () => {
    expect(leerConfiguracionDeLeads({})).toEqual({
      ingestSecret: null,
      notifyEmails: [],
    });
  });

  it('un secreto vacío o con espacios cuenta como ausente', () => {
    expect(
      leerConfiguracionDeLeads({ LEADS_INGEST_SECRET: '   ' }).ingestSecret,
    ).toBeNull();
  });

  it('lee el secreto y varias casillas sin repetidas, en minúsculas', () => {
    expect(
      leerConfiguracionDeLeads({
        LEADS_INGEST_SECRET: ' abc-secreto-largo-123 ',
        LEADS_NOTIFY_EMAIL:
          'Ventas@Orix.com, soporte@orix.com ,ventas@orix.com,',
      }),
    ).toEqual({
      ingestSecret: 'abc-secreto-largo-123',
      notifyEmails: ['ventas@orix.com', 'soporte@orix.com'],
    });
  });
});
