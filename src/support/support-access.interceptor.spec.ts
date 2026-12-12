import { lastValueFrom, of, throwError } from 'rxjs';
import { SupportAccessInterceptor } from './support-access.interceptor';

describe('SupportAccessInterceptor', () => {
  const registrar = jest.fn();
  const interceptor = new SupportAccessInterceptor({ registrar } as never);
  const request = { supportSession: { id: 's1' } };
  const response = { statusCode: 200 };
  const context = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as never;

  beforeEach(() => registrar.mockClear());

  it('registra la respuesta y el tamaño del listado', async () => {
    await lastValueFrom(
      interceptor.intercept(context, {
        handle: () => of({ items: ['a'] }),
      } as never),
    );
    expect(registrar).toHaveBeenCalledWith(request, 200, { items: ['a'] });
  });

  it('un error no lo asienta: lo hace el filtro global con el status ya traducido', async () => {
    const error = new Error('dominio');
    await expect(
      lastValueFrom(
        interceptor.intercept(context, {
          handle: () => throwError(() => error),
        } as never),
      ),
    ).rejects.toBe(error);
    expect(registrar).not.toHaveBeenCalled();
  });

  it('sin sesión de soporte no registra nada', async () => {
    const sinSesion = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({}),
        getResponse: () => response,
      }),
    } as never;
    await lastValueFrom(
      interceptor.intercept(sinSesion, { handle: () => of({}) } as never),
    );
    expect(registrar).not.toHaveBeenCalled();
  });

  it('en GraphQL registra con el campo consultado', async () => {
    const req = { supportSession: { id: 's1' } };
    const gqlContext = {
      getType: () => 'graphql',
      getArgs: () => [{}, {}, { req }, { fieldName: 'salesSummary' }],
      getArgByIndex: (i: number) =>
        [{}, {}, { req }, { fieldName: 'salesSummary' }][i],
      getClass: () => Object,
      getHandler: () => () => undefined,
    } as never;
    await lastValueFrom(
      interceptor.intercept(gqlContext, {
        handle: () => of({ total: 1 }),
      } as never),
    );
    expect(registrar).toHaveBeenCalledWith(
      req,
      200,
      { total: 1 },
      { fieldName: 'salesSummary' },
    );
  });
});
