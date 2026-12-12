import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProcessConfigService } from './process-config.service';
import { ModuleConfigService } from './module-config.service';
import { ConfigurableProcess } from './entities/module-config.entity';
import { TechnicalSettingsService } from './technical-settings/technical-settings.service';
import { AccesoDeLaEmpresa } from '../platform/access/acceso-de-la-empresa.service';

describe('ProcessConfigService', () => {
  let service: ProcessConfigService;
  let configs: { parametros: jest.Mock; fila: jest.Mock; guardar: jest.Mock };
  let acceso: { habilitado: jest.Mock };
  let tecnicos: { vigentes: jest.Mock; fijar: jest.Mock };

  beforeEach(() => {
    configs = {
      parametros: jest.fn().mockResolvedValue(null),
      fila: jest.fn().mockResolvedValue(null),
      guardar: jest.fn().mockResolvedValue(undefined),
    };
    acceso = { habilitado: jest.fn().mockResolvedValue(true) };
    tecnicos = {
      vigentes: jest.fn().mockResolvedValue({
        valores: { frequencyMinutes: 15, batchSize: 50, maxAttempts: 3 },
      }),
      fijar: jest.fn().mockResolvedValue(undefined),
    };
    service = new ProcessConfigService(
      configs as unknown as ModuleConfigService,
      acceso as unknown as AccesoDeLaEmpresa,
      tecnicos as unknown as TechnicalSettingsService,
    );
  });

  it('un proceso que no es uno de los cinco es 404', () => {
    expect(() => service.procesoConfigurable('dispatch')).toThrow(
      NotFoundException,
    );
    expect(() => service.procesoConfigurable('inventado')).toThrow(
      NotFoundException,
    );
    expect(service.procesoConfigurable('repurchase')).toBe('repurchase');
  });

  it('un proceso de un módulo que la plataforma no habilitó es 403 MODULE_DISABLED (y el de otra empresa no cambia)', async () => {
    acceso.habilitado.mockImplementation((id: string) =>
      Promise.resolve(id !== 'd-a'),
    );
    await expect(
      service.procesoHabilitado('document_reading', 'd-a'),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'MODULE_DISABLED' },
    });
    expect(acceso.habilitado).toHaveBeenCalledWith('d-a', 'document_reading');
    await expect(
      service.procesoHabilitado('document_reading', 'd-b'),
    ).resolves.toBe('document_reading');
  });

  it('el aviso de efectivo es del núcleo: no pide módulo habilitado', async () => {
    acceso.habilitado.mockResolvedValue(false);
    await expect(service.procesoHabilitado('cash_alerts', 'd-a')).resolves.toBe(
      'cash_alerts',
    );
    expect(acceso.habilitado).not.toHaveBeenCalled();
  });

  it('el 404 de un proceso que no existe va antes que el módulo', async () => {
    await expect(
      service.procesoHabilitado('dispatch', 'd-a'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(acceso.habilitado).not.toHaveBeenCalled();
  });

  it('sin configuración rigen los de omisión y isDefault es true', async () => {
    const v = await service.vigentes('d1', ConfigurableProcess.REPURCHASE);
    expect(v.isDefault).toBe(true);
    expect(v.params.anticipationDays).toBe(3);
    expect(v.updatedAt).toBeNull();
    expect(v.fields.length).toBeGreaterThan(0);
  });

  it('guardar valida, guarda sólo lo que vino y con el usuario', async () => {
    configs.fila.mockResolvedValue({
      params: { anticipationDays: 5 },
      updatedAt: new Date('2026-10-17T10:00:00Z'),
      updatedByUserId: 'u1',
    });
    const v = await service.guardar(
      'd1',
      ConfigurableProcess.REPURCHASE,
      { anticipationDays: 5 },
      'u1',
    );
    expect(configs.guardar).toHaveBeenCalledWith(
      'd1',
      'repurchase',
      { anticipationDays: 5 },
      'u1',
      undefined,
    );
    expect(v.params.anticipationDays).toBe(5);
    expect(v.isDefault).toBe(false);
    expect(v.updatedByUserId).toBe('u1');
  });

  it('guardar con un parámetro inválido es 400 y no escribe', async () => {
    await expect(
      service.guardar(
        'd1',
        ConfigurableProcess.REPURCHASE,
        { anticipationDays: 99 },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(configs.guardar).not.toHaveBeenCalled();
  });

  it('obtener lee la fila de la distribuidora pedida', async () => {
    configs.parametros.mockResolvedValue({ minOrders: 6 });
    const v = await service.obtener('d9', ConfigurableProcess.REPURCHASE);
    expect(configs.parametros).toHaveBeenCalledWith('d9', 'repurchase');
    expect(v.minOrders).toBe(6);
  });

  it('todos devuelve los siete procesos (el express tiene su propia ruta)', async () => {
    expect(await service.todos('d1')).toHaveLength(7);
  });

  describe('ajustes técnicos de la plataforma', () => {
    const LECTOR = ConfigurableProcess.DOCUMENT_READING;

    it('al proceso le llegan juntos los de la empresa y los técnicos', async () => {
      configs.parametros.mockResolvedValue({ proposalTtlHours: 72 });
      const v = await service.obtener('d1', LECTOR);
      expect(v).toMatchObject({ proposalTtlHours: 72, batchSize: 50 });
      expect(tecnicos.vigentes).toHaveBeenCalledWith('d1', LECTOR);
    });

    it('un proceso sin técnicos no consulta los ajustes', async () => {
      await service.obtener('d1', ConfigurableProcess.REPURCHASE);
      expect(tecnicos.vigentes).not.toHaveBeenCalled();
    });

    it('v1 los muestra; la v3 de la empresa, no, y no cuentan para isDefault', async () => {
      const v1 = await service.vigentes('d1', LECTOR);
      expect(v1.params.batchSize).toBe(50);
      expect(v1.isDefault).toBe(false);

      const v3 = await service.vigentesDeLaEmpresa('d1', LECTOR);
      expect(v3.params).not.toHaveProperty('batchSize');
      expect(v3.fields.map((c) => c.key)).not.toEqual(
        expect.arrayContaining(['batchSize']),
      );
      expect(Object.keys(v3.params)).toEqual(v3.fields.map((c) => c.key));
      expect(v3.isDefault).toBe(true);
    });

    it('v3 rechaza un técnico aunque traiga el valor vigente', async () => {
      await expect(
        service.guardarDeLaEmpresa('d1', LECTOR, { batchSize: 50 }, 'u1'),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PROCESS_PARAMS_PLATFORM_OWNED' },
      });
      expect(configs.guardar).not.toHaveBeenCalled();
    });

    it('v1 acepta el técnico vigente sin guardarlo y rechaza uno distinto', async () => {
      await service.guardar(
        'd1',
        LECTOR,
        { proposalTtlHours: 72, batchSize: 50 },
        'u1',
      );
      expect(configs.guardar).toHaveBeenCalledWith(
        'd1',
        LECTOR,
        { proposalTtlHours: 72 },
        'u1',
        undefined,
      );
      configs.guardar.mockClear();
      await expect(
        service.guardar('d1', LECTOR, { batchSize: 10 }, 'u1'),
      ).rejects.toMatchObject({
        response: { code: 'PROCESS_PARAMS_PLATFORM_OWNED' },
      });
      expect(configs.guardar).not.toHaveBeenCalled();
    });

    it('una plantilla reparte: lo propio a la empresa y el técnico distinto como excepción, en la misma transacción', async () => {
      const manager = { id: 'tx' } as never;
      await service.sembrar(
        manager,
        'd1',
        LECTOR,
        { proposalTtlHours: 72, batchSize: 10, maxAttempts: 3 },
        'u1',
      );
      expect(configs.guardar).toHaveBeenCalledWith(
        'd1',
        LECTOR,
        { proposalTtlHours: 72 },
        'u1',
        manager,
      );
      expect(tecnicos.fijar).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            key: 'document_reading.batchSize',
            distributorId: 'd1',
            value: 10,
          }),
        ],
        manager,
      );
    });
  });
});
