import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCoverageZoneDto } from '../dto/create-coverage-zone.dto';
import { UpdateCoverageZoneDto } from '../dto/update-coverage-zone.dto';
import { CreateCoverageZoneV1Dto } from '../dto/create-coverage-zone.dto';
import { UpdateCoverageZoneV1Dto } from '../dto/update-coverage-zone.dto';

async function erroresDeRecargo(
  clase:
    | typeof CreateCoverageZoneDto
    | typeof UpdateCoverageZoneDto
    | typeof CreateCoverageZoneV1Dto
    | typeof UpdateCoverageZoneV1Dto,
  body: object,
): Promise<string[]> {
  const errores = await validate(plainToInstance(clase, body));
  return errores
    .filter((e) => e.property === 'surchargeValue')
    .flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('EsRecargoValido', () => {
  it('editar sólo el monto de una zona fija no se valida como porcentaje', async () => {
    expect(
      await erroresDeRecargo(UpdateCoverageZoneDto, { surchargeValue: 700 }),
    ).toEqual([]);
  });

  it('un porcentaje mayor a 100 se rechaza si el tipo viene en el body', async () => {
    expect(
      await erroresDeRecargo(UpdateCoverageZoneDto, {
        surchargeType: 'percentage',
        surchargeValue: 700,
      }),
    ).toEqual([
      'surchargeValue: un recargo porcentual tiene que estar entre 0 y 100',
    ]);
  });

  it('un monto fijo alto es válido', async () => {
    expect(
      await erroresDeRecargo(UpdateCoverageZoneDto, {
        surchargeType: 'fixed',
        surchargeValue: 700,
      }),
    ).toEqual([]);
  });

  it('un recargo negativo se rechaza aunque no venga el tipo', async () => {
    expect(
      await erroresDeRecargo(UpdateCoverageZoneDto, { surchargeValue: -1 }),
    ).toEqual([
      'surchargeValue: un recargo tiene que estar entre 0 y 99999999.99',
    ]);
  });

  it('un monto fijo más grande que la columna se rechaza en el DTO (no llega a la base)', async () => {
    expect(
      await erroresDeRecargo(CreateCoverageZoneDto, {
        surchargeType: 'fixed',
        surchargeValue: 1e30,
      }),
    ).not.toEqual([]);
  });

  it('el recargo admite hasta dos decimales y no acepta NaN ni infinito', async () => {
    expect(
      await erroresDeRecargo(CreateCoverageZoneDto, { surchargeValue: 12.345 }),
    ).not.toEqual([]);
    expect(
      await erroresDeRecargo(CreateCoverageZoneDto, { surchargeValue: 12.34 }),
    ).toEqual([]);
    expect(
      await erroresDeRecargo(CreateCoverageZoneDto, {
        surchargeValue: Infinity,
      }),
    ).not.toEqual([]);
  });
});

async function erroresDe(body: object, campo: string): Promise<string[]> {
  const errores = await validate(plainToInstance(CreateCoverageZoneDto, body));
  return errores
    .filter((e) => e.property === campo)
    .flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('CreateCoverageZoneDto · nombre y prioridad', () => {
  it.each(['', '   ', '\t\n'])('el nombre %j no se acepta', async (name) => {
    expect(await erroresDe({ name }, 'name')).not.toEqual([]);
  });

  it('el nombre se recorta antes de guardarse', () => {
    const dto = plainToInstance(CreateCoverageZoneDto, { name: '  Centro  ' });
    expect(dto.name).toBe('Centro');
  });

  it('la prioridad no pasa de 9999 ni es negativa', async () => {
    expect(await erroresDe({ priority: 10000 }, 'priority')).not.toEqual([]);
    expect(await erroresDe({ priority: 2147483648 }, 'priority')).not.toEqual(
      [],
    );
    expect(await erroresDe({ priority: -1 }, 'priority')).not.toEqual([]);
    expect(await erroresDe({ priority: 9999 }, 'priority')).toEqual([]);
  });
});

describe('DTOs de la v1 (congelados): sin los topes de la v3', () => {
  it.each([CreateCoverageZoneV1Dto, UpdateCoverageZoneV1Dto])(
    'el recargo acepta más decimales y un monto sin tope, pero no negativos',
    async (clase) => {
      expect(await erroresDeRecargo(clase, { surchargeValue: 1e9 })).toEqual(
        [],
      );
      expect(await erroresDeRecargo(clase, { surchargeValue: -1 })).toEqual([
        'surchargeValue: un recargo no puede ser negativo',
      ]);
    },
  );

  it('el alta acepta prioridad 10000 y nombre en blanco, y no recorta el nombre', async () => {
    const dto = plainToInstance(CreateCoverageZoneV1Dto, {
      name: '  ',
      polygon: [
        [-55.9, -27.36],
        [-55.88, -27.36],
        [-55.88, -27.38],
      ],
      priority: 10000,
    });
    expect(dto.name).toBe('  ');
    expect(await validate(dto)).toEqual([]);
  });

  it('la edición acepta prioridad 10000 y mantiene la vigencia con null', async () => {
    const dto = plainToInstance(UpdateCoverageZoneV1Dto, {
      priority: 10000,
      validFrom: null,
    });
    expect(await validate(dto)).toEqual([]);
  });

  it('la edición v1 sigue validando lo común: prioridad negativa y vigencia', async () => {
    const errores = await validate(
      plainToInstance(UpdateCoverageZoneV1Dto, {
        priority: -1,
        validFrom: '2026-10-01T00:00:00Z',
        validUntil: '2026-09-01T00:00:00Z',
      }),
    );
    expect(errores.map((e) => e.property).sort()).toEqual([
      'priority',
      'validUntil',
    ]);
  });
});
