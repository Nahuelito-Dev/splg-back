import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISO_KEY } from '../../common/decorators/permiso.decorator';
import { RoleType } from '../../common/constants/role-type.enum';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotent.decorator';
import { InsuranceInstallmentController } from './insurance-installment.controller';
import { InsurancePolicyController } from './insurance-policy.controller';
import { InsurerController } from './insurer.controller';

interface ArgCustom {
  data?: { required?: boolean | 'staff' };
}
type Clase = { name: string; prototype: object };

const ENDPOINTS: Array<[Clase, string[]]> = [
  [InsurerController, ['findAll', 'findOne', 'create', 'update', 'remove']],
  [
    InsurancePolicyController,
    ['ofCar', 'create', 'findOne', 'update', 'cancel'],
  ],
  [
    InsuranceInstallmentController,
    ['findAll', 'findOne', 'update', 'uploadReceipt', 'approve', 'pay'],
  ],
];

describe('endpoints de seguros', () => {
  it.each(
    ENDPOINTS.flatMap(([clase, metodos]) =>
      metodos.map((m) => [`${clase.name}.${m}`, clase, m] as const),
    ),
  )(
    '%s acota por distribuidora (X-Distributor obligatorio)',
    (_n, clase, metodo) => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        clase,
        metodo,
      ) as Record<string, ArgCustom>;
      expect(Object.values(args).some((a) => Boolean(a.data?.required))).toBe(
        true,
      );
    },
  );

  it.each([
    [InsurerController, 'create'],
    [InsurancePolicyController, 'create'],
    [InsurancePolicyController, 'cancel'],
    [InsuranceInstallmentController, 'uploadReceipt'],
    [InsuranceInstallmentController, 'pay'],
  ] as Array<[Clase, string]>)(
    '%s.%s acepta Idempotency-Key',
    (clase, metodo) => {
      const handler = (clase.prototype as Record<string, object>)[metodo];
      expect(Reflect.getMetadata(IDEMPOTENT_KEY, handler)).toBe(true);
    },
  );

  it.each(
    ENDPOINTS.flatMap(([clase, metodos]) =>
      metodos.map((m) => [`${clase.name}.${m}`, clase, m] as const),
    ),
  )(
    '%s sólo entra el personal (401 sin token y 403 por rol y permiso)',
    (_n, clase, metodo) => {
      const handler = (clase.prototype as Record<string, object>)[metodo];
      expect(Reflect.getMetadata(ROLES_KEY, clase)).toEqual([
        RoleType.ADMIN,
        RoleType.SUPER_ADMIN,
      ]);
      const permisos = Reflect.getMetadata(PERMISO_KEY, handler) as string[];
      expect(permisos).toHaveLength(1);
      expect(permisos[0]).toMatch(/^flota\.(ver|gestionar)$/);
    },
  );
});
