import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EntityManager } from 'typeorm';
import { ConsentimientoService } from './consentimiento.service';
import {
  TipoDeDocumentoLegal,
  UserConsent,
} from '../entities/user-consent.entity';

function cuerpoDe(fn: () => unknown): Record<string, unknown> {
  try {
    fn();
  } catch (error) {
    return (error as { getResponse(): Record<string, unknown> }).getResponse();
  }
  return {};
}

function codigoDe(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return (error as { getResponse(): { code?: string } }).getResponse().code;
  }
  return undefined;
}

describe('ConsentimientoService', () => {
  const config = {
    get: () => ({ termsVersion: '2026-11-17', privacyVersion: '2026-11-20' }),
  } as unknown as ConfigService;
  const service = new ConsentimientoService(config);
  const valido = {
    acceptedTerms: true,
    termsVersion: '2026-11-17',
    acceptedPrivacy: true,
    privacyVersion: '2026-11-20',
  };

  describe('resolver, con el consentimiento exigido (v3)', () => {
    it('acepta los dos documentos en su versión vigente', () => {
      expect(service.resolver(valido, true)).toEqual([
        { tipo: TipoDeDocumentoLegal.TERMS, version: '2026-11-17' },
        { tipo: TipoDeDocumentoLegal.PRIVACY, version: '2026-11-20' },
      ]);
    });

    it.each([
      ['no manda nada', {}, 'TERMS_NOT_ACCEPTED'],
      [
        'rechaza los términos',
        { ...valido, acceptedTerms: false },
        'TERMS_NOT_ACCEPTED',
      ],
      [
        'no manda la privacidad',
        { ...valido, acceptedPrivacy: undefined },
        'PRIVACY_NOT_ACCEPTED',
      ],
      [
        'rechaza la privacidad',
        { ...valido, acceptedPrivacy: false },
        'PRIVACY_NOT_ACCEPTED',
      ],
    ])('400 si %s', (_caso, pedido, code) => {
      expect(() => service.resolver(pedido, true)).toThrow(BadRequestException);
      expect(codigoDe(() => service.resolver(pedido, true))).toBe(code);
    });

    it.each([
      [
        'términos viejos',
        { ...valido, termsVersion: '2026-01-01' },
        'TERMS_VERSION_OUTDATED',
      ],
      [
        'términos sin versión',
        { ...valido, termsVersion: undefined },
        'TERMS_VERSION_OUTDATED',
      ],
      [
        'privacidad de otra versión (la de los términos)',
        { ...valido, privacyVersion: '2026-11-17' },
        'PRIVACY_VERSION_OUTDATED',
      ],
    ])('409 con %s', (_caso, pedido, code) => {
      expect(() => service.resolver(pedido, true)).toThrow(ConflictException);
      expect(codigoDe(() => service.resolver(pedido, true))).toBe(code);
    });
  });

  it('el 409 trae la versión vigente en `currentVersion`', () => {
    expect(
      cuerpoDe(() =>
        service.resolver({ ...valido, termsVersion: '2026-01-01' }, true),
      ),
    ).toMatchObject({
      statusCode: 409,
      code: 'TERMS_VERSION_OUTDATED',
      currentVersion: '2026-11-17',
    });
    expect(
      cuerpoDe(() =>
        service.resolver({ ...valido, privacyVersion: '2026-01-01' }, true),
      ),
    ).toMatchObject({
      code: 'PRIVACY_VERSION_OUTDATED',
      currentVersion: '2026-11-20',
    });
  });

  describe('resolver, con el consentimiento opcional (rutas anteriores)', () => {
    it('sin nada no guarda nada y no falla', () => {
      expect(service.resolver({}, false)).toEqual([]);
    });

    it('guarda sólo el documento que vino aceptado', () => {
      expect(
        service.resolver(
          { acceptedTerms: true, termsVersion: '2026-11-17' },
          false,
        ),
      ).toEqual([{ tipo: TipoDeDocumentoLegal.TERMS, version: '2026-11-17' }]);
    });

    it('lo que viene tiene que ser válido: versión vieja es 409', () => {
      expect(
        codigoDe(() =>
          service.resolver(
            { acceptedPrivacy: true, privacyVersion: '2020-01-01' },
            false,
          ),
        ),
      ).toBe('PRIVACY_VERSION_OUTDATED');
    });

    it('aceptar en false es 400, y una versión sin aceptar también', () => {
      expect(
        codigoDe(() => service.resolver({ acceptedTerms: false }, false)),
      ).toBe('TERMS_NOT_ACCEPTED');
      expect(
        codigoDe(() => service.resolver({ termsVersion: '2026-11-17' }, false)),
      ).toBe('TERMS_NOT_ACCEPTED');
    });
  });

  it('sin configuración usa la versión por defecto', () => {
    const sinConfig = new ConsentimientoService({
      get: () => undefined,
    } as unknown as ConfigService);
    expect(
      sinConfig.resolver(
        {
          acceptedTerms: true,
          termsVersion: '2026-11-17',
          acceptedPrivacy: true,
          privacyVersion: '2026-11-17',
        },
        true,
      ),
    ).toHaveLength(2);
  });

  describe('registrar', () => {
    function managerConRepo() {
      const repo = {
        create: jest.fn((x: Partial<UserConsent>) => x),
        save: jest.fn().mockResolvedValue(undefined),
      };
      const manager = {
        getRepository: jest.fn().mockReturnValue(repo),
      } as unknown as EntityManager;
      return { repo, manager };
    }

    it('guarda una fila por documento, con la IP y el agente', async () => {
      const { repo, manager } = managerConRepo();

      await service.registrar(
        manager,
        'u1',
        [
          { tipo: TipoDeDocumentoLegal.TERMS, version: '2026-11-17' },
          { tipo: TipoDeDocumentoLegal.PRIVACY, version: '2026-11-20' },
        ],
        { ip: '1.2.3.4', userAgent: 'x'.repeat(300) },
      );

      const [filas] = repo.save.mock.calls[0] as [Partial<UserConsent>[]];
      expect(filas).toHaveLength(2);
      expect(filas[0]).toMatchObject({
        userId: 'u1',
        documentType: 'TERMS',
        version: '2026-11-17',
        ip: '1.2.3.4',
      });
      expect(filas[0].userAgent).toHaveLength(255);
      expect(filas[1]).toMatchObject({
        documentType: 'PRIVACY',
        version: '2026-11-20',
      });
    });

    it('sin documentos no toca la base', async () => {
      const { repo, manager } = managerConRepo();
      await service.registrar(manager, 'u1', [], { ip: null, userAgent: null });
      expect(repo.save).not.toHaveBeenCalled();
    });
  });
});
