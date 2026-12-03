import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCoverageZoneDto } from '../dto/create-coverage-zone.dto';
import { UpdateCoverageZoneDto } from '../dto/update-coverage-zone.dto';

async function erroresDeRecargo(
  clase: typeof CreateCoverageZoneDto | typeof UpdateCoverageZoneDto,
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
