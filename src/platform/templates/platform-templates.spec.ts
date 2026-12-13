import { BadRequestException, HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Repository } from 'typeorm';
import type { CoverageZoneService } from '../../coverage-zone/coverage-zone.service';
import {
  CreatePlatformTemplateDto,
  PlatformTemplatesQueryDto,
  UpdatePlatformTemplateDto,
} from './dto/platform-template.dto';
import {
  PlatformTemplate,
  PlatformTemplateKind,
} from './entities/platform-template.entity';
import { PlatformTemplatesController } from './platform-templates.controller';
import {
  aDto,
  cantidadDeItems,
  plantillaInvalida,
  PlatformTemplatesService,
} from './platform-templates.service';
import { validarContenido } from './template-payload';

const CUADRADO = [
  [-55.9, -27.36],
  [-55.88, -27.36],
  [-55.88, -27.38],
  [-55.9, -27.38],
];
const CATALOGO = {
  items: [
    { type: 'Garrafa 10 kg', weight: 10, price: 15000, container_price: 45000 },
    { type: 'Garrafa 15 kg', weight: 15, price: 21500.5, description: 'x' },
  ],
};
const ZONAS = {
  zones: [
    { name: 'Centro', polygon: CUADRADO, color: '#FF7A00' },
    { name: 'Oeste', polygon: CUADRADO, label: 'Lejos' },
  ],
};
const PROCESOS = { processes: { fleet_planner: { cronHour: 4 } } };

function fila(parcial: Partial<PlatformTemplate> = {}): PlatformTemplate {
  return Object.assign(new PlatformTemplate(), {
    templateId: 'p-1',
    kind: PlatformTemplateKind.CATALOG,
    name: 'Catálogo base',
    region: null,
    version: 1,
    payload: CATALOGO,
    isActive: true,
    createdBy: 'u-1',
    updatedBy: 'u-1',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    deletedAt: null,
    ...parcial,
  });
}

async function respuestaDe(promesa: Promise<unknown>): Promise<{
  status: number;
  cuerpo: { code?: string; message: string | string[] };
}> {
  try {
    await promesa;
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    return {
      status: error.getStatus(),
      cuerpo: error.getResponse() as {
        code?: string;
        message: string | string[];
      },
    };
  }
  throw new Error('no falló');
}

describe('validarContenido', () => {
  it('acepta un catálogo, unas zonas y unos parámetros válidos', async () => {
    const catalogo = await validarContenido(
      PlatformTemplateKind.CATALOG,
      CATALOGO,
    );
    expect(catalogo).toEqual({ errores: [], contenido: CATALOGO });
    expect(
      (await validarContenido(PlatformTemplateKind.COVERAGE_ZONES, ZONAS))
        .errores,
    ).toEqual([]);
    expect(
      await validarContenido(PlatformTemplateKind.PROCESS_PARAMS, PROCESOS),
    ).toEqual({ errores: [], contenido: PROCESOS });
  });

  it('rechaza lo que no es un objeto', async () => {
    for (const payload of [null, [], 'x', 3]) {
      expect(
        await validarContenido(PlatformTemplateKind.CATALOG, payload),
      ).toEqual({
        errores: ['payload: tiene que ser un objeto'],
        contenido: {},
      });
    }
  });

  it('catálogo: nombra el campo, traduce y marca lo que sobra y lo repetido', async () => {
    const { errores } = await validarContenido(PlatformTemplateKind.CATALOG, {
      otro: 1,
      items: [
        { type: 'A', weight: -1, price: 0, stock: 5 },
        { type: ' a ', weight: 10, price: 10 },
        'no es un producto',
        { weight: 10, price: 10 },
      ],
    });
    expect(errores).toEqual(
      expect.arrayContaining([
        'payload.otro: el campo no corresponde',
        'payload.items[0].stock: el campo no corresponde',
        'payload.items[0].weight: weight debe ser mayor que 0',
        'payload.items[0].price: price debe ser mayor que 0',
        'payload.items: el producto «a» está repetido',
      ]),
    );
    expect(errores.some((e) => e.startsWith('payload.items[3].type: '))).toBe(
      true,
    );
  });

  it('catálogo: exige de 1 a 50 productos y que `items` sea una lista', async () => {
    const vacio = await validarContenido(PlatformTemplateKind.CATALOG, {
      items: [],
    });
    expect(vacio.errores.join()).toContain('payload.items: ');
    const sinLista = await validarContenido(PlatformTemplateKind.CATALOG, {
      items: 'x',
    });
    expect(sinLista.errores.length).toBeGreaterThan(0);
    const muchos = await validarContenido(PlatformTemplateKind.CATALOG, {
      items: Array.from({ length: 51 }, (_, i) => ({
        type: `Garrafa ${i}`,
        weight: 10,
        price: 1,
      })),
    });
    expect(muchos.errores).toHaveLength(1);
  });

  it('zonas: valida cada zona con las reglas del alta y los nombres repetidos', async () => {
    const { errores } = await validarContenido(
      PlatformTemplateKind.COVERAGE_ZONES,
      {
        zones: [
          { name: 'Centro', polygon: CUADRADO },
          { name: 'CENTRO', polygon: [[-55.9, -27.36]], surchargeValue: 5 },
        ],
      },
    );
    expect(errores).toEqual(
      expect.arrayContaining([
        'payload.zones[1].surchargeValue: el campo no corresponde',
        'payload.zones: la zona «CENTRO» está repetido',
      ]),
    );
    expect(errores.some((e) => e.startsWith('payload.zones[1].polygon'))).toBe(
      true,
    );
  });

  it('procesos: pide al menos uno, sólo los configurables y dentro de su rango', async () => {
    expect(
      await validarContenido(PlatformTemplateKind.PROCESS_PARAMS, {
        processes: {},
        extra: 1,
      }),
    ).toEqual({
      errores: [
        'payload.extra: el campo no corresponde',
        'payload.processes: indicá al menos un proceso con sus parámetros',
      ],
      contenido: { processes: {} },
    });
    expect(
      (
        await validarContenido(PlatformTemplateKind.PROCESS_PARAMS, {
          processes: [],
        })
      ).errores,
    ).toHaveLength(1);
    const malo = await validarContenido(PlatformTemplateKind.PROCESS_PARAMS, {
      processes: { fleet_planner: { cronHour: 99 }, nada: {} },
    });
    expect(malo.errores).toHaveLength(2);
    expect(malo.errores[0]).toMatch(/^payload\.processes\.fleet_planner: /);
    expect(malo.errores[1]).toBe(
      'payload.processes.nada: no es un proceso automático configurable',
    );
    expect(malo.contenido).toEqual({
      processes: { fleet_planner: { cronHour: 99 } },
    });
  });
});

describe('PlatformTemplatesService', () => {
  const repo = {
    findAndCount: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn((datos: Partial<PlatformTemplate>) => fila(datos)),
    save: jest.fn((f: PlatformTemplate) => Promise.resolve(f)),
    softRemove: jest.fn().mockResolvedValue(undefined),
  };
  const zonas = { assertPoligonoValido: jest.fn() };
  const servicio = new PlatformTemplatesService(
    repo as unknown as Repository<PlatformTemplate>,
    zonas as unknown as CoverageZoneService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    zonas.assertPoligonoValido.mockResolvedValue(undefined);
  });

  it('lista las activas del tipo pedido, paginadas', async () => {
    repo.findAndCount.mockResolvedValue([[fila()], 7]);
    const query = {
      kind: PlatformTemplateKind.CATALOG,
      includeInactive: false,
      limit: 5,
      offset: 10,
    };
    expect(await servicio.listar(query)).toEqual({
      data: [aDto(fila())],
      total: 7,
      limit: 5,
      offset: 10,
    });
    expect(repo.findAndCount).toHaveBeenCalledWith({
      where: { kind: PlatformTemplateKind.CATALOG, isActive: true },
      order: { kind: 'ASC', name: 'ASC', templateId: 'ASC' },
      take: 5,
      skip: 10,
    });
  });

  it('con includeInactive lista todos los tipos y también las inactivas', async () => {
    repo.findAndCount.mockResolvedValue([[], 0]);
    await servicio.listar({ includeInactive: true, limit: 20, offset: 0 });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} }),
    );
  });

  it('obtiene una plantilla con la cantidad de ítems, o 404', async () => {
    repo.findOne.mockResolvedValue(fila());
    expect(await servicio.obtener('p-1')).toMatchObject({
      templateId: 'p-1',
      itemCount: 2,
      payload: CATALOGO,
    });
    repo.findOne.mockResolvedValue(null);
    expect(await respuestaDe(servicio.obtener('p-9'))).toMatchObject({
      status: 404,
      cuerpo: { code: 'TEMPLATE_NOT_FOUND' },
    });
  });

  it('cuenta los ítems de cada tipo', () => {
    expect(cantidadDeItems(PlatformTemplateKind.CATALOG, CATALOGO)).toBe(2);
    expect(cantidadDeItems(PlatformTemplateKind.COVERAGE_ZONES, ZONAS)).toBe(2);
    expect(cantidadDeItems(PlatformTemplateKind.PROCESS_PARAMS, PROCESOS)).toBe(
      1,
    );
  });

  it('crea en la versión 1, activa y con quien la hizo', async () => {
    const creada = await servicio.crear(
      { kind: PlatformTemplateKind.CATALOG, name: 'Nueva', payload: CATALOGO },
      'super-1',
    );
    expect(repo.create).toHaveBeenCalledWith({
      kind: PlatformTemplateKind.CATALOG,
      name: 'Nueva',
      region: null,
      payload: CATALOGO,
      isActive: true,
      version: 1,
      createdBy: 'super-1',
      updatedBy: 'super-1',
    });
    expect(creada).toMatchObject({ name: 'Nueva', version: 1, itemCount: 2 });
  });

  it('crea inactiva y con región si se pide', async () => {
    await servicio.crear(
      {
        kind: PlatformTemplateKind.PROCESS_PARAMS,
        name: 'Procesos',
        region: 'Misiones',
        isActive: false,
        payload: PROCESOS,
      },
      'super-1',
    );
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ region: 'Misiones', isActive: false }),
    );
    expect(zonas.assertPoligonoValido).not.toHaveBeenCalled();
  });

  it('contenido inválido: 400 TEMPLATE_INVALID con un mensaje por campo y no guarda', async () => {
    const r = await respuestaDe(
      servicio.crear(
        {
          kind: PlatformTemplateKind.CATALOG,
          name: 'Mala',
          payload: { items: [{ type: 'A', weight: 10, price: 0 }] },
        },
        'super-1',
      ),
    );
    expect(r.status).toBe(400);
    expect(r.cuerpo.code).toBe('TEMPLATE_INVALID');
    expect(r.cuerpo.message).toEqual([
      'payload.items[0].price: price debe ser mayor que 0',
    ]);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('zonas: la geometría la juzga PostGIS; un polígono inválido es 400 con su posición', async () => {
    zonas.assertPoligonoValido
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new BadRequestException('El polígono no es válido'),
      );
    const r = await respuestaDe(
      servicio.crear(
        {
          kind: PlatformTemplateKind.COVERAGE_ZONES,
          name: 'Zonas',
          payload: ZONAS,
        },
        'super-1',
      ),
    );
    expect(r.cuerpo).toMatchObject({
      code: 'TEMPLATE_INVALID',
      message: ['payload.zones[1].polygon: El polígono no es válido'],
    });
    expect(zonas.assertPoligonoValido).toHaveBeenCalledTimes(2);
  });

  it('zonas: una falla que no es de validación no se disfraza de 400', async () => {
    zonas.assertPoligonoValido.mockRejectedValue(new Error('sin base'));
    await expect(
      servicio.crear(
        {
          kind: PlatformTemplateKind.COVERAGE_ZONES,
          name: 'Zonas',
          payload: ZONAS,
        },
        'super-1',
      ),
    ).rejects.toThrow('sin base');
  });

  it('nombre repetido: el único de la base se traduce a 409; otro error pasa', async () => {
    repo.save.mockRejectedValueOnce({ code: '23505' });
    const dto = {
      kind: PlatformTemplateKind.CATALOG,
      name: 'Repetida',
      payload: CATALOGO,
    };
    expect(await respuestaDe(servicio.crear(dto, 'super-1'))).toMatchObject({
      status: 409,
      cuerpo: { code: 'TEMPLATE_NAME_TAKEN' },
    });
    repo.save.mockRejectedValueOnce(new Error('caída'));
    await expect(servicio.crear(dto, 'super-1')).rejects.toThrow('caída');
  });

  it('modifica lo que viene, sube la versión y anota quién', async () => {
    repo.findOne.mockResolvedValue(fila({ version: 3 }));
    const r = await servicio.modificar(
      'p-1',
      {
        name: 'Otro nombre',
        region: null,
        isActive: false,
        payload: { items: [{ type: 'Tubo', weight: 30, price: 1 }] },
      },
      'super-2',
    );
    expect(r).toMatchObject({
      name: 'Otro nombre',
      region: null,
      isActive: false,
      version: 4,
      itemCount: 1,
    });
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ updatedBy: 'super-2', createdBy: 'u-1' }),
    );
  });

  it('modificar sólo la región no toca el resto', async () => {
    repo.findOne.mockResolvedValue(fila());
    expect(
      await servicio.modificar('p-1', { region: 'Chaco' }, 'super-2'),
    ).toMatchObject({ name: 'Catálogo base', region: 'Chaco', version: 2 });
  });

  it('modificar sin datos es 400; una que no existe, 404; contenido inválido, 400', async () => {
    expect(
      await respuestaDe(servicio.modificar('p-1', {}, 'super-2')),
    ).toMatchObject({ status: 400 });
    expect(repo.findOne).not.toHaveBeenCalled();
    repo.findOne.mockResolvedValue(null);
    expect(
      await respuestaDe(servicio.modificar('p-9', { name: 'Xy' }, 'super-2')),
    ).toMatchObject({ status: 404 });
    repo.findOne.mockResolvedValue(fila());
    expect(
      await respuestaDe(
        servicio.modificar('p-1', { payload: { items: [] } }, 'super-2'),
      ),
    ).toMatchObject({ status: 400, cuerpo: { code: 'TEMPLATE_INVALID' } });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('la baja es lógica', async () => {
    const f = fila();
    repo.findOne.mockResolvedValue(f);
    await servicio.darDeBaja('p-1');
    expect(repo.softRemove).toHaveBeenCalledWith(f);
    repo.findOne.mockResolvedValue(null);
    expect(await respuestaDe(servicio.darDeBaja('p-9'))).toMatchObject({
      status: 404,
    });
  });

  it('vista previa del catálogo: precios con dos decimales', async () => {
    repo.findOne.mockResolvedValue(fila());
    expect(await servicio.vistaPrevia('p-1')).toEqual({
      templateId: 'p-1',
      kind: PlatformTemplateKind.CATALOG,
      name: 'Catálogo base',
      version: 1,
      products: [
        {
          type: 'Garrafa 10 kg',
          weight: 10,
          price: '15000.00',
          containerPrice: '45000.00',
          description: null,
        },
        {
          type: 'Garrafa 15 kg',
          weight: 15,
          price: '21500.50',
          containerPrice: null,
          description: 'x',
        },
      ],
      zones: [],
      processes: [],
    });
  });

  it('vista previa de zonas y de procesos (con el valor por omisión al lado)', async () => {
    repo.findOne.mockResolvedValue(
      fila({ kind: PlatformTemplateKind.COVERAGE_ZONES, payload: ZONAS }),
    );
    expect((await servicio.vistaPrevia('p-1')).zones).toEqual([
      { name: 'Centro', label: null, color: '#FF7A00', polygon: CUADRADO },
      { name: 'Oeste', label: 'Lejos', color: null, polygon: CUADRADO },
    ]);
    repo.findOne.mockResolvedValue(
      fila({ kind: PlatformTemplateKind.PROCESS_PARAMS, payload: PROCESOS }),
    );
    const { processes, products } = await servicio.vistaPrevia('p-1');
    expect(products).toEqual([]);
    expect(processes).toHaveLength(1);
    expect(processes[0]).toMatchObject({ process: 'fleet_planner' });
    expect(processes[0].params).toEqual([
      expect.objectContaining({ key: 'cronHour', value: 4, default: 3 }),
    ]);
    repo.findOne.mockResolvedValue(null);
    expect(await respuestaDe(servicio.vistaPrevia('p-9'))).toMatchObject({
      status: 404,
    });
  });

  describe('paraElAlta', () => {
    it('sin elecciones no consulta nada', async () => {
      expect(await servicio.paraElAlta({})).toEqual({
        plantillas: [],
        noAplicables: [],
      });
      expect(repo.findOne).not.toHaveBeenCalled();
    });

    it('devuelve las elegidas en orden: catálogo, zonas, procesos', async () => {
      const cat = fila();
      const zon = fila({
        templateId: 'p-2',
        kind: PlatformTemplateKind.COVERAGE_ZONES,
        payload: ZONAS,
      });
      const pro = fila({
        templateId: 'p-3',
        kind: PlatformTemplateKind.PROCESS_PARAMS,
        payload: PROCESOS,
      });
      repo.findOne
        .mockResolvedValueOnce(cat)
        .mockResolvedValueOnce(zon)
        .mockResolvedValueOnce(pro);
      expect(
        await servicio.paraElAlta({
          processParams: 'p-3',
          coverageZones: 'p-2',
          catalog: 'p-1',
        }),
      ).toEqual({ plantillas: [cat, zon, pro], noAplicables: [] });
    });

    it('dice por qué no se puede aplicar cada una, con el campo del pedido', async () => {
      repo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(fila({ kind: PlatformTemplateKind.CATALOG }))
        .mockResolvedValueOnce(
          fila({
            name: 'Vieja',
            kind: PlatformTemplateKind.PROCESS_PARAMS,
            payload: { processes: { fleet_planner: { cronHour: 99 } } },
          }),
        );
      const r = await servicio.paraElAlta({
        catalog: 'p-9',
        coverageZones: 'p-1',
        processParams: 'p-3',
      });
      expect(r.plantillas).toEqual([]);
      expect(r.noAplicables).toEqual([
        {
          field: 'templates.catalog',
          message: 'La plantilla no existe o está inactiva',
        },
        {
          field: 'templates.coverageZones',
          message: 'La plantilla es de otro tipo',
        },
        {
          field: 'templates.processParams',
          message: expect.stringMatching(
            /^El contenido de la plantilla «Vieja» ya no es válido: payload\.processes\.fleet_planner: /,
          ) as unknown as string,
        },
      ]);
    });

    it('una inactiva no se aplica; una zona con polígono que dejó de valer, tampoco', async () => {
      repo.findOne
        .mockResolvedValueOnce(fila({ isActive: false }))
        .mockResolvedValueOnce(
          fila({ kind: PlatformTemplateKind.COVERAGE_ZONES, payload: ZONAS }),
        );
      zonas.assertPoligonoValido.mockRejectedValue(
        new BadRequestException('El polígono no es válido'),
      );
      const r = await servicio.paraElAlta({
        catalog: 'p-1',
        coverageZones: 'p-2',
      });
      expect(r.noAplicables.map((n) => n.field)).toEqual([
        'templates.catalog',
        'templates.coverageZones',
      ]);
      expect(r.noAplicables[1].message).toContain('payload.zones[0].polygon');
    });
  });

  it('plantillaInvalida arma el 400 con su código', () => {
    const e = plantillaInvalida(['a', 'b']);
    expect(e.getStatus()).toBe(400);
    expect(e.getResponse()).toMatchObject({
      code: 'TEMPLATE_INVALID',
      message: ['a', 'b'],
    });
  });
});

describe('PlatformTemplatesController (fino: delega en el servicio)', () => {
  const servicio = {
    listar: jest.fn().mockResolvedValue('lista'),
    crear: jest.fn().mockResolvedValue('creada'),
    obtener: jest.fn().mockResolvedValue('una'),
    vistaPrevia: jest.fn().mockResolvedValue('previa'),
    modificar: jest.fn().mockResolvedValue('modificada'),
    darDeBaja: jest.fn().mockResolvedValue(undefined),
  };
  const c = new PlatformTemplatesController(
    servicio as unknown as PlatformTemplatesService,
  );

  it('pasa cada pedido con quien lo hace', async () => {
    const query = { includeInactive: false, limit: 20, offset: 0 };
    expect(await c.listar(query)).toBe('lista');
    expect(servicio.listar).toHaveBeenCalledWith(query);
    const alta = {
      kind: PlatformTemplateKind.CATALOG,
      name: 'Nueva',
      payload: CATALOGO,
    };
    expect(await c.crear(alta, 'super-1')).toBe('creada');
    expect(servicio.crear).toHaveBeenCalledWith(alta, 'super-1');
    expect(await c.obtener('p-1')).toBe('una');
    expect(await c.vistaPrevia('p-1')).toBe('previa');
    expect(await c.modificar('p-1', { name: 'Xy' }, 'super-1')).toBe(
      'modificada',
    );
    expect(servicio.modificar).toHaveBeenCalledWith(
      'p-1',
      { name: 'Xy' },
      'super-1',
    );
    await c.darDeBaja('p-1');
    expect(servicio.darDeBaja).toHaveBeenCalledWith('p-1');
  });
});

describe('DTO de plantillas', () => {
  const campos = async (Clase: new () => object, cuerpo: object) =>
    (
      await validate(plainToInstance(Clase, cuerpo), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map((e) => e.property);

  it('alta: recorta el nombre, vacía la región y exige tipo, nombre y contenido', async () => {
    const dto = plainToInstance(CreatePlatformTemplateDto, {
      kind: 'catalog',
      name: '  Catálogo   base ',
      region: '   ',
      payload: {},
    });
    expect(await validate(dto)).toEqual([]);
    expect(dto).toMatchObject({ name: 'Catálogo base', region: null });
    expect(
      plainToInstance(CreatePlatformTemplateDto, { region: ' Misiones ' })
        .region,
    ).toBe('Misiones');
    expect(
      plainToInstance(CreatePlatformTemplateDto, { region: 7 }).region,
    ).toBe(7);
    expect(
      await campos(CreatePlatformTemplateDto, {
        kind: 'otra',
        name: 'x',
        region: 'y',
        payload: [],
        isActive: 'si',
        extra: 1,
      }),
    ).toEqual(['extra', 'kind', 'name', 'region', 'payload', 'isActive']);
  });

  it('modificación: todo opcional, `kind` no se cambia', async () => {
    expect(await campos(UpdatePlatformTemplateDto, {})).toEqual([]);
    expect(
      await campos(UpdatePlatformTemplateDto, {
        region: null,
        isActive: false,
      }),
    ).toEqual([]);
    expect(
      await campos(UpdatePlatformTemplateDto, {
        kind: 'catalog',
        name: 'x',
        payload: 'y',
      }),
    ).toEqual(['kind', 'name', 'payload']);
  });

  it('consulta: pasa los textos a número y booleano y valida los rangos', async () => {
    const q = plainToInstance(PlatformTemplatesQueryDto, {
      kind: 'coverage_zones',
      includeInactive: 'true',
      limit: '5',
      offset: '10',
    });
    expect(await validate(q)).toEqual([]);
    expect(q).toMatchObject({ includeInactive: true, limit: 5, offset: 10 });
    expect(
      plainToInstance(PlatformTemplatesQueryDto, { includeInactive: 'false' })
        .includeInactive,
    ).toBe(false);
    const porOmision = plainToInstance(PlatformTemplatesQueryDto, {});
    expect(porOmision).toMatchObject({ limit: 20, offset: 0 });
    expect(
      await campos(PlatformTemplatesQueryDto, {
        kind: 'x',
        includeInactive: 'quizas',
        limit: '0',
        offset: '-1',
      }),
    ).toEqual(['kind', 'includeInactive', 'limit', 'offset']);
  });
});
