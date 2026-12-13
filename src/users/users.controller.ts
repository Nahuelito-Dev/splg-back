import type { Response } from 'express';
import { V1_Y_V3 } from '../common/constants/versiones';
import { ApiTotal, informarTotal } from '../common/http/total';
import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Res,
  UploadedFile,
  ParseUUIDPipe,
  HttpStatus,
  HttpCode,
  ForbiddenException,
  NotFoundException,
  Version,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiBearerAuth,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiTooManyRequestsResponse,
  ApiServiceUnavailableResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { User } from './entities/user.entity';
import { UsersService } from './users.service';
import { UserPhotoService } from './user-photo.service';
import { DownloadQueryDto } from '../s3/dto/download-link.dto';
import {
  ApiSubirFoto,
  ApiVerFoto,
  responderFoto,
  SubirFotoInterceptor,
} from '../s3/photo-http';
import { UpdateUserDto } from './dto/update-user.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/isPublic.decorator';
import { CheckUserExistsDto } from './dto/check-user-exists.dto';
import { BlockUserDto } from './dto/block-user.dto';
import { Auth } from '../common/decorators/auth.decorator';
import { RoleType } from '../common/constants/role-type.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import {
  esAdministrador,
  esElMismoUsuario,
  esSuperAdminDePlataforma,
} from '../common/utils/alcance.util';
import { CurrentDistributor } from '../common/decorators/current-distributor.decorator';
import { MessageResponseDto } from '../common/dtos/message-response.dto';
import { UserMapper } from './user.mapper';
import { UserResponseDto } from './dto/user-response.dto';
import { EmailParamDto, TelefonoParamDto } from './dto/usuario-params.dto';
import {
  BloqueoDeUsuarioDto,
  ListadoDeUsuariosDto,
  UsuarioExisteDto,
} from './dto/usuarios-response.dto';
import { Permiso } from '../common/decorators/permiso.decorator';
import { CODIGOS_DE_ERROR, conCodigo } from '../common/errors/con-codigo';
import { Alcance } from '../common/decorators/alcance.decorator';
import {
  AutoridadSobreCuentas,
  type AutorizarEnTransaccion,
  type OpcionesSobreCuentas,
  type VeredictoSobreCuenta,
} from '../common/permisos/autoridad-sobre-cuentas';
import { QueryRemovedUsersDto } from './dto/query-removed-users.dto';
import {
  RemovedUsersPageDto,
  type RemovedUserItemDto,
} from './dto/removed-users-response.dto';

/**
 * Lo que responde la regla sobre la cuenta de otro (`AutoridadSobreCuentas`),
 * para el Swagger de cada endpoint que la aplica.
 */
const REGLA_SOBRE_CUENTAS_403 =
  'Sobre la cuenta de otro: un chofer pide `personal.gestionar`, un cliente `clientes.gestionar` y un ' +
  'administrador `administradores.gestionar` (`PERMISSION_DENIED`); además, un administrador con permisos que ' +
  'quien pide no tiene (o con el rol de sistema, si quien pide no los tiene todos) no se modifica, bloquea ni da ' +
  'de baja (`STAFF_ROLE_TARGET_OUTRANKS`). El super admin pasa siempre.';

@ApiTags('Users')
@ApiBearerAuth()
@Controller({ path: 'users', version: V1_Y_V3 })
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly userPhoto: UserPhotoService,
    private readonly autoridad: AutoridadSobreCuentas,
  ) {}

  /** El DTO del usuario con `photoUrl` como URL firmada vigente. */
  private async toDto(user: User): Promise<UserResponseDto> {
    await this.userPhoto.firmar(user);
    return UserMapper.toDto(user);
  }

  @Get('email/:email')
  // La cuenta propia (login y «mi cuenta» del panel); desde plataforma, la
  // cuenta buscada por correo exacto para las operaciones de identidad (D7), sin
  // direcciones de clientes ni choferes; con sesión de soporte, las de la empresa.
  @Alcance('ambos')
  @ApiOperation({
    summary: 'Get user by email',
    description:
      'Devuelve el usuario con su rol, perfil y direcciones. Exige ' +
      'token: era publico y cualquiera podia leer los datos de una cuenta ' +
      'con solo conocer el correo. Para saber si un correo ya esta en uso ' +
      'esta POST /users/check-exists, que contesta solo booleanos.',
  })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiBadRequestResponse({ description: 'No es un correo' })
  @ApiForbiddenResponse({ description: 'No es su cuenta' })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiUnauthorizedResponse({ description: 'Sin token o token inválido' })
  async findOneByEmail(
    @Param() { email }: EmailParamDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto> {
    // H-65: las apps lo usan para leer la cuenta propia al entrar; ver la de
    // otro queda para el panel.
    if (
      !esAdministrador(user) &&
      email.trim().toLowerCase() !== user.email.toLowerCase()
    ) {
      throw new ForbiddenException('No podés ver a otro usuario');
    }
    const encontrado = await this.usersService.findOneByEmail(email);
    const propia = esElMismoUsuario(encontrado.userId, user);
    if (esSuperAdminDePlataforma(user) && !propia) {
      // Plataforma: la cuenta por correo exacto (bloqueo, baja por pedido del
      // titular, D7), pero las direcciones de un cliente o un chofer son de la
      // operación de las empresas: no salen.
      const rol = encontrado.role?.type;
      if (
        rol !== String(RoleType.ADMIN) &&
        rol !== String(RoleType.SUPER_ADMIN)
      ) {
        encontrado.addresses = [];
      }
    } else if (esAdministrador(user) && !propia) {
      await this.assertDeSuDistribuidora(encontrado.userId, distributorId);
    }
    return this.toDto(encontrado);
  }

  @Get()
  @Alcance('ambos')
  @Permiso('clientes.ver')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Get all users with pagination and search',
    description:
      '`term` busca en correo, nombre y teléfono; `role` filtra por tipo ' +
      'de rol. Un admin de empresa ve sólo los usuarios de su distribuidora ' +
      '(H-66); un super admin ve todos, o los de la distribuidora que ' +
      'indique en `X-Distributor`. Orden: fecha de alta, la más nueva ' +
      'primero (con la misma fecha, por id).',
  })
  @ApiOkResponse({ type: ListadoDeUsuariosDto })
  @ApiTotal()
  @ApiBadRequestResponse({ description: 'role inválido' })
  async findAll(
    @Query() paginationDto: QueryUsersDto,
    @Res({ passthrough: true }) res: Response,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<ListadoDeUsuariosDto> {
    const { users, maxUsers } = await this.usersService.findAll(
      paginationDto,
      distributorId,
    );
    informarTotal(res, maxUsers);
    await this.userPhoto.firmar(users);
    return { users: users.map((u) => UserMapper.toDto(u)), maxUsers };
  }

  @Get('removed')
  @Version('3')
  @Alcance('empresa')
  @Permiso('personal.gestionar', 'administradores.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Listar las bajas de choferes y administradores de la empresa',
    description:
      'Incluye sólo cuentas dadas de baja de la distribuidora en contexto. `canRestore` usa la misma regla de autoridad del restore y además informa si el plan ya alcanzó su tope. En modo soporte es sólo lectura y no permite restaurar.',
  })
  @ApiOkResponse({ type: RemovedUsersPageDto })
  @ApiBadRequestResponse({ description: 'Parámetros de consulta inválidos' })
  @ApiForbiddenResponse({
    description:
      'No tiene ninguno de los permisos para gestionar personal o administradores, o pidió un rol que no puede ver',
  })
  async findRemoved(
    @Query() query: QueryRemovedUsersDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor({ required: 'staff' }) distributorId: string,
  ): Promise<RemovedUsersPageDto> {
    if (user.role === RoleType.SUPER_ADMIN && !user.actuaComoEmpresaPropia) {
      const page = await this.usersService.findRemoved(query, distributorId);
      return {
        ...page,
        items: page.items.map((item) => ({
          ...this.sinEstadoDelPlan(item),
          canRestore: false,
          restoreBlockedReason: 'COMPANY_ACCOUNT_RESTORE_NOT_ALLOWED',
        })),
      };
    }
    const visibles = await this.rolesVisibles(user, query.role);
    if (visibles.length === 0) {
      throw new ForbiddenException('No tenés permiso para ver esas bajas');
    }
    const page = await this.usersService.findRemoved(
      visibles.length === 1 && !query.role
        ? Object.assign(query, { role: visibles[0] })
        : query,
      distributorId,
    );
    const veredictos = await this.autoridad.autoridadEnLote(
      user,
      page.items.map((item) => ({ userId: item.id, rol: item.role })),
      distributorId,
    );
    const items = page.items.map(({ planHasCapacity, ...item }) =>
      this.conRestauracion(item, planHasCapacity, veredictos.get(item.id)),
    );
    return { ...page, items };
  }

  private sinEstadoDelPlan(
    item: RemovedUserItemDto & { planHasCapacity: boolean },
  ): RemovedUserItemDto {
    const { planHasCapacity, ...dto } = item;
    void planHasCapacity;
    return dto;
  }

  private async rolesVisibles(
    user: AuthenticatedUser,
    requested: RoleType.DELIVERY | RoleType.ADMIN | undefined,
  ): Promise<Array<RoleType.DELIVERY | RoleType.ADMIN>> {
    const candidates = requested
      ? [requested]
      : [RoleType.DELIVERY, RoleType.ADMIN];
    const results = await Promise.all(
      candidates.map(async (role) =>
        (await this.autoridad.puedeAdministrarRol(user, role)) ? role : null,
      ),
    );
    return results.filter(
      (role): role is RoleType.DELIVERY | RoleType.ADMIN => role !== null,
    );
  }

  private conRestauracion(
    item: RemovedUserItemDto,
    planHasCapacity: boolean,
    veredicto: VeredictoSobreCuenta | undefined,
  ): RemovedUserItemDto {
    if (!planHasCapacity) {
      return {
        ...item,
        canRestore: false,
        restoreBlockedReason: 'PLAN_LIMIT_REACHED',
      };
    }
    if (!veredicto?.puede) {
      return {
        ...item,
        canRestore: false,
        restoreBlockedReason: veredicto?.codigo ?? 'INSUFFICIENT_AUTHORITY',
      };
    }
    // Mismo orden que el restore: tope del plan, autoridad y, al final, el
    // conflicto de correo o teléfono que ya trae el ítem.
    return item;
  }

  @Put('me/photo')
  @Alcance('ambos')
  @ApiSubirFoto(
    'Subir o reemplazar mi foto de perfil',
    UserResponseDto,
    'La sube cada usuario (cliente, chofer o admin) para su propia cuenta.',
    { conNotFound: false },
  )
  @SubirFotoInterceptor()
  async uploadMyPhoto(
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UserResponseDto> {
    return UserMapper.toDto(await this.userPhoto.subir(user.user_id, file));
  }

  @Delete('me/photo')
  @Alcance('ambos')
  @ApiOperation({
    summary: 'Sacar mi foto de perfil',
    description:
      'Quita la referencia a la foto (el objeto se borra del bucket en ' +
      'segundo plano). No da de baja la cuenta.',
  })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiUnauthorizedResponse({ description: 'Sin token o token inválido' })
  async removeMyPhoto(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UserResponseDto> {
    return UserMapper.toDto(await this.userPhoto.quitar(user.user_id));
  }

  @Get('me/photo')
  @Alcance('ambos')
  @ApiVerFoto('Ver mi foto de perfil')
  async getMyPhoto(
    @Query() query: DownloadQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ): Promise<void> {
    responderFoto(res, query.modo, await this.userPhoto.enlace(user.user_id));
  }

  @Delete('me')
  @Auth(RoleType.CUSTOMER)
  @ApiOperation({
    summary: 'El cliente da de baja su propia cuenta (baja lógica)',
    description:
      'Su usuario, perfil y direcciones quedan dados de baja y dejan de ' +
      'aparecer; sus pedidos y registros se conservan. La cuenta de Firebase ' +
      'se deshabilita, no se borra. **Es definitivo desde la app**: no puede ' +
      'volver a iniciar sesión, el correo y el teléfono quedan reservados ' +
      '(no se puede registrar de nuevo con los mismos: 409) y, para ' +
      'reactivarla, tiene que contactar a la distribuidora. Si tiene pedidos ' +
      'en curso (reservados, pendientes, aceptados o en camino, en cualquier ' +
      'distribuidora) se rechaza con 409. Con el token anterior, el servidor ' +
      'responde 401: la sesión terminó con la baja.',
  })
  @ApiOkResponse({ type: MessageResponseDto })
  @ApiConflictResponse({
    description: 'Tiene pedidos en curso: hay que esperar o cancelarlos',
  })
  @HttpCode(HttpStatus.OK)
  async removeMe(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MessageResponseDto> {
    return await this.usersService.removeOwnAccount(user.user_id);
  }

  @Put(':id/photo')
  // Alguno de los tres para entrar; la regla pide el del rol de la cuenta.
  @Permiso(
    'clientes.gestionar',
    'personal.gestionar',
    'administradores.gestionar',
  )
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiSubirFoto(
    'Subir o reemplazar la foto de perfil de un usuario',
    UserResponseDto,
    'Un admin de empresa sólo la de su personal (choferes y admins de su ' +
      'distribuidora); la de un cliente es de su propia cuenta o del ' +
      'administrador general (403 para el admin de empresa).',
  )
  @ApiForbiddenResponse({
    description: `Es la cuenta de un cliente (para un admin de empresa). ${REGLA_SOBRE_CUENTAS_403}`,
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @SubirFotoInterceptor()
  async uploadPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto> {
    if (!esElMismoUsuario(id, user)) {
      await this.assertPuedeAdministrar(id, user, distributorId);
    }
    return UserMapper.toDto(await this.userPhoto.subir(id, file));
  }

  @Delete(':id/photo')
  @Permiso(
    'clientes.gestionar',
    'personal.gestionar',
    'administradores.gestionar',
  )
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Sacar la foto de perfil de un usuario',
    description:
      'Mismas reglas que subirla. Quita la referencia (el objeto se borra ' +
      'del bucket en segundo plano); no da de baja al usuario.',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiForbiddenResponse({
    description: `Es la cuenta de un cliente (para un admin de empresa). ${REGLA_SOBRE_CUENTAS_403}`,
  })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiBadRequestResponse({ description: 'El id no es un UUID' })
  async removePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto> {
    if (!esElMismoUsuario(id, user)) {
      await this.assertPuedeAdministrar(id, user, distributorId);
    }
    return UserMapper.toDto(await this.userPhoto.quitar(id));
  }

  @Get(':id/photo')
  // Desde plataforma, la foto de las mismas cuentas que ya devuelve
  // `GET /users/:id` con su `photoUrl` (super admins y admins de empresa), para
  // renovar la URL firmada sin sesión de soporte; clientes y choferes, 404.
  @Alcance('ambos')
  @ApiVerFoto(
    'Ver la foto de perfil de un usuario',
    'El id no es un UUID o el modo no es válido',
  )
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiForbiddenResponse({ description: 'No es su cuenta' })
  async getPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DownloadQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
    @Res() res: Response,
  ): Promise<void> {
    if (!esAdministrador(user) && !esElMismoUsuario(id, user)) {
      throw new ForbiddenException('No podés ver a otro usuario');
    }
    if (esAdministrador(user) && !esElMismoUsuario(id, user)) {
      await this.assertPuedeVer(id, user, distributorId);
    }
    responderFoto(res, query.modo, await this.userPhoto.enlace(id));
  }

  @Get(':id')
  @Alcance('ambos')
  @ApiOperation({
    summary: 'Get user by ID',
    description:
      'En plataforma, sólo devuelve super admins y admins de empresa; clientes y choferes responden 404. Dentro de una empresa conserva el alcance habitual de esa empresa.',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiForbiddenResponse({ description: 'No es su cuenta' })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiUnauthorizedResponse({ description: 'Sin token o token inválido' })
  @ApiBadRequestResponse({ description: 'El id no es un UUID' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto> {
    if (!esAdministrador(user) && !esElMismoUsuario(id, user)) {
      throw new ForbiddenException('No podés ver a otro usuario');
    }
    if (esAdministrador(user) && !esElMismoUsuario(id, user)) {
      await this.assertPuedeVer(id, user, distributorId);
    }
    return this.toDto(await this.usersService.findOne(id));
  }

  @Get('phone/:phoneNumber')
  @Alcance('ambos')
  @Permiso('clientes.ver')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Get user by phone number',
    description:
      'En plataforma, sólo busca super admins y admins de empresa; clientes y choferes responden 404. Dentro de una empresa conserva el alcance habitual de esa empresa.',
  })
  @ApiOkResponse({
    type: UserResponseDto,
    description: 'El usuario, o vacío si nadie tiene ese teléfono',
  })
  @ApiBadRequestResponse({ description: 'No está en formato E.164' })
  @ApiNotFoundResponse({ description: 'Es de otra distribuidora' })
  async findOneByPhone(
    @Param() { phoneNumber }: TelefonoParamDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto | null> {
    const encontrado = await this.usersService.findOneByPhone(phoneNumber);
    if (!encontrado) return null;
    await this.assertPuedeVer(encontrado.userId, user, distributorId);
    return this.toDto(encontrado);
  }

  @Public()
  @Post('check-exists')
  // Público y con respuesta booleana: sirve para enumerar cuentas. Cupo bajo por
  // IP (sin sesión el tracker es la IP) para que no se pueda recorrer una lista.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Check if user exists by email or phone',
    description:
      'Público. Máximo 10 consultas por minuto y por IP (429): contesta si una cuenta existe, así que no puede usarse para recorrer listas.',
  })
  @ApiTooManyRequestsResponse({ description: 'Superó el cupo por minuto' })
  @ApiOkResponse({ type: UsuarioExisteDto })
  @ApiBadRequestResponse({ description: 'Sin correo ni teléfono' })
  @HttpCode(HttpStatus.OK)
  async checkUserExists(
    @Body() dto: CheckUserExistsDto,
  ): Promise<UsuarioExisteDto> {
    return await this.usersService.checkUserExists(dto.email, dto.phoneNumber);
  }

  @Patch(':id')
  // Identidad de plataforma (D7): sin sesión, sólo super admins y clientes
  // (`assertPuedeAdministrar`); con sesión de soporte, sólo lectura.
  @Alcance('ambos')
  // Sin `@Permiso`: cada uno edita su propia cuenta (cliente, chofer o admin).
  // Sobre la de otro, la regla de `AutoridadSobreCuentas` pide el permiso del
  // rol de esa cuenta.
  @ApiOperation({
    summary: 'Update user by ID',
    description:
      'Cada uno edita su nombre y teléfono. Un administrador edita además la cuenta de otro (nombre, teléfono, ' +
      'bloqueo y contraseña) con el permiso del rol de esa cuenta: chofer `personal.gestionar`, administrador ' +
      '`administradores.gestionar` y todos los permisos de su rol. La contraseña de otro administrador sólo la ' +
      'cambia el super admin (403 `ADMIN_PASSWORD_NOT_CHANGEABLE`): la cambia él con el enlace de ' +
      '`POST /email/password-reset`.',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiForbiddenResponse({
    description:
      'No es su cuenta, pide contraseña o bloqueo sin ser admin, se bloquea a sí mismo, o es la cuenta de un ' +
      'cliente (para un admin de empresa). La contraseña de otro administrador, sin ser super admin ' +
      `(\`ADMIN_PASSWORD_NOT_CHANGEABLE\`). ${REGLA_SOBRE_CUENTAS_403}`,
  })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiConflictResponse({
    description:
      'Teléfono en uso por otro usuario (aunque esté dado de baja), o sin cuenta de acceso',
  })
  @ApiBadRequestResponse({
    description:
      'Datos inválidos (p. ej.: Se envió un dato que no corresponde: Correo electrónico; Teléfono: fuera del formato E.164 +549...)',
  })
  @ApiUnauthorizedResponse({ description: 'Sin token o token inválido' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateUserDto: UpdateUserDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto> {
    const isAdmin = esAdministrador(user);

    // Ownership: un no-admin SOLO puede modificarse a sí mismo (anti-IDOR), y
    // sólo sus datos de contacto.
    if (!isAdmin && !esElMismoUsuario(id, user)) {
      throw new ForbiddenException('No podés modificar a otro usuario');
    }

    let autorizar: AutorizarEnTransaccion | undefined;
    if (isAdmin) {
      if (updateUserDto.blocked === true && esElMismoUsuario(id, user)) {
        throw new ForbiddenException('No podés bloquearte a vos mismo');
      }
      autorizar = await this.assertPuedeAdministrar(id, user, distributorId, {
        cambiaContraseña: updateUserDto.password !== undefined,
      });
    }

    // Contraseña y bloqueo son de administración: rechazarlos en lugar de
    // ignorarlos, para que nadie crea que cambió algo que no cambió.
    if (
      !isAdmin &&
      (updateUserDto.password !== undefined ||
        updateUserDto.blocked !== undefined)
    ) {
      throw new ForbiddenException(
        'Sólo un administrador puede cambiar la contraseña o el bloqueo',
      );
    }

    const payload = isAdmin
      ? updateUserDto
      : this.pickSelfEditableFields(updateUserDto);

    return this.toDto(await this.usersService.update(id, payload, autorizar));
  }

  /**
   * Un administrador con distribuidora en contexto (admin de empresa, o super
   * admin con "ver como") sólo ve usuarios de ella: sus choferes, sus admins
   * y los clientes que le compraron o que ella dio de alta. Si no, 404: no se revela que existe
   * (H-66).
   */
  /**
   * La cuenta propia no se acota: el administrador general que eligió una
   * distribuidora con "Ver como" no pertenece a ella y tiene que poder leerse
   * al entrar. El 404 no nombra el id: para quien pregunta, no existe.
   */
  private async assertDeSuDistribuidora(
    userId: string,
    distributorId: string | null,
  ): Promise<void> {
    if (!distributorId) return;
    if (!(await this.usersService.perteneceA(userId, distributorId))) {
      throw new NotFoundException('Usuario no encontrado');
    }
  }

  /**
   * Fuera de soporte, la plataforma sólo conoce sus super admins y admins de
   * empresa. El resto de las cuentas pertenece a la operación.
   */
  private async assertPuedeVer(
    userId: string,
    user: AuthenticatedUser,
    distributorId: string | null,
  ): Promise<void> {
    if (esSuperAdminDePlataforma(user)) {
      const { rol } = await this.usersService.findAlcance(userId);
      if (rol !== RoleType.ADMIN && rol !== RoleType.SUPER_ADMIN) {
        throw new NotFoundException('Usuario no encontrado');
      }
    }
    await this.assertDeSuDistribuidora(userId, distributorId);
  }

  /**
   * Modificar, bloquear o borrar una cuenta. Además de ser de su
   * distribuidora, un admin de empresa sólo administra a su personal
   * (choferes y admins). Un cliente puede comprarle a varias distribuidoras:
   * resetearle la contraseña o bloquearlo desde una afectaría a las otras,
   * así que su cuenta la administra el administrador general (H-66, H-73).
   */
  private async assertPuedeAdministrar(
    userId: string,
    user: AuthenticatedUser,
    distributorId: string | null,
    opciones: OpcionesSobreCuentas = {},
  ): Promise<AutorizarEnTransaccion | undefined> {
    // Fuera de soporte, la plataforma sólo administra cuentas de plataforma y
    // admins de empresa. Clientes y choferes son datos operativos.
    if (user.role === RoleType.SUPER_ADMIN && !distributorId) {
      const { rol } = await this.usersService.findAlcance(userId);
      if (
        rol !== String(RoleType.SUPER_ADMIN) &&
        rol !== String(RoleType.ADMIN)
      ) {
        throw new NotFoundException('Usuario no encontrado');
      }
    }
    await this.assertDeSuDistribuidora(userId, distributorId);
    if (user.role !== RoleType.ADMIN) return undefined;
    const destino = await this.usersService.findAlcance(userId);
    // Un super admin no es de ninguna distribuidora (H-62, H-76).
    if (destino.rol === RoleType.SUPER_ADMIN) {
      throw new NotFoundException('Usuario no encontrado');
    }
    if (destino.rol === RoleType.CUSTOMER) {
      throw new ForbiddenException(
        'La cuenta de un cliente la administra el administrador general',
      );
    }
    // Nadie sube ni baja a quien tiene más permisos (17/11). Se controla acá
    // (corta antes de tocar Firebase) y se repite dentro de la transacción que
    // escribe, con el cerrojo de los roles de la empresa.
    const cuenta = { userId, rol: destino.rol };
    await this.autoridad.assertPuedeAdministrarA(
      user,
      cuenta,
      distributorId,
      opciones,
    );
    return (manager) =>
      this.autoridad.assertPuedeAdministrarA(user, cuenta, distributorId, {
        ...opciones,
        manager,
      });
  }

  /** Campos que un usuario puede cambiar de su propio perfil. */
  private pickSelfEditableFields(dto: UpdateUserDto): Partial<UpdateUserDto> {
    const { full_name, phone_number } = dto;
    return {
      ...(full_name !== undefined && { full_name }),
      ...(phone_number !== undefined && { phone_number }),
    };
  }

  @Delete(':id')
  // Identidad de plataforma (D7): sin sesión, sólo super admins y clientes
  // (`assertPuedeAdministrar`); con sesión de soporte, sólo lectura.
  @Alcance('ambos')
  // Alguno de los tres para entrar; la regla pide el del rol de la cuenta.
  @Permiso(
    'clientes.gestionar',
    'personal.gestionar',
    'administradores.gestionar',
  )
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Dar de baja un usuario (baja lógica)',
    description:
      'El usuario y sus perfiles quedan dados de baja y dejan de aparecer; ' +
      'sus pedidos y registros se conservan. La cuenta de Firebase se ' +
      'deshabilita, no se borra (H-74). Un chofer con pedidos en curso no se ' +
      'puede dar de baja (409).',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiOkResponse({ type: MessageResponseDto })
  @ApiBadRequestResponse({ description: 'El id no es un UUID' })
  @ApiForbiddenResponse({
    description: `Es la cuenta de un cliente (para un admin de empresa), o la propia. ${REGLA_SOBRE_CUENTAS_403}`,
  })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiConflictResponse({
    description:
      'Es un chofer con pedidos aceptados o en camino (hay que cancelarlos o reasignarlos antes), un chofer con una rendición pendiente (CU-181), o el último administrador activo de su distribuidora o el último super administrador, o el último administrador activo que puede gestionar los roles y permisos de la distribuidora (`LAST_ROLES_MANAGER`)',
  })
  @HttpCode(HttpStatus.OK)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<MessageResponseDto> {
    if (esElMismoUsuario(id, user)) {
      throw new ForbiddenException('No podés darte de baja a vos mismo');
    }
    const autorizar = await this.assertPuedeAdministrar(
      id,
      user,
      distributorId,
    );
    return await this.usersService.remove(id, { autorizar });
  }

  @Post(':id/restore')
  @Version('3')
  // Lo hace la empresa: restaura el mismo que puede dar de baja. Sin sesión de
  // soporte, el administrador general sólo restaura cuentas de la plataforma
  // (otros administradores generales); con sesión es sólo lectura.
  @Alcance('ambos')
  @Permiso('personal.gestionar', 'administradores.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Restaurar un usuario dado de baja',
    description:
      'Deshace la baja lógica y devuelve todo lo que apagó con la misma fecha: el usuario, sus perfiles, su legajo (vuelve como estaba, vinculado a la cuenta) y el vehículo que liberó; la cuenta de acceso se rehabilita. Lo hace el administrador de la empresa sobre sus choferes (`personal.gestionar`) y sus administradores (`administradores.gestionar`, con las mismas reglas que la baja). Las cuentas de clientes no se restauran por acá: son de la plataforma y compran en varias empresas (`CUSTOMER_RESTORE_NOT_ALLOWED`). El administrador general no restaura cuentas de una empresa. Restaurar un chofer o administrador cuenta para el tope de su plan. El radar de despacho no se toca: el chofer vuelve a él cuando su app informa su posición. Responde el usuario restaurado.',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: UserResponseDto })
  @ApiBadRequestResponse({ description: 'El id no es un UUID' })
  @ApiForbiddenResponse({
    description: `Es la cuenta de un cliente (\`CUSTOMER_RESTORE_NOT_ALLOWED\`), o de una empresa y pide el administrador general (\`COMPANY_ACCOUNT_RESTORE_NOT_ALLOWED\`). ${REGLA_SOBRE_CUENTAS_403} El administrador general con sesión de soporte (\`SUPPORT_READ_ONLY\`).`,
  })
  @ApiNotFoundResponse({
    description: 'No existe o es de otra distribuidora',
  })
  @ApiConflictResponse({
    description:
      'No está dado de baja (`USER_NOT_DELETED`); la empresa ya tiene el máximo de choferes o administradores de su plan (`PLAN_LIMIT_REACHED`); su correo o teléfono ya los usa otra cuenta activa (`USER_RESTORE_CONFLICT`); su cuenta de acceso ya no existe en el proveedor y reintentar no lo arregla (`AUTH_ACCOUNT_MISSING`)',
  })
  @ApiServiceUnavailableResponse({
    description:
      'No se pudo habilitar la cuenta de acceso: la cuenta sigue dada de baja, reintentá (`AUTH_PROVIDER_UNAVAILABLE`)',
  })
  async restore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UserResponseDto> {
    const destino = await this.usersService.findAlcanceDeBaja(id);
    let autorizar: AutorizarEnTransaccion | undefined;
    if (user.role === RoleType.ADMIN) {
      if (
        !distributorId ||
        !(await this.usersService.perteneceADeBaja(id, distributorId))
      ) {
        throw new NotFoundException('Usuario no encontrado');
      }
      if (destino.rol === String(RoleType.CUSTOMER)) {
        throw conCodigo(
          ForbiddenException,
          403,
          'La cuenta de un cliente no se restaura desde la distribuidora: es de la plataforma y compra en varias empresas',
          CODIGOS_DE_ERROR.CUSTOMER_RESTORE_NOT_ALLOWED,
        );
      }
      if (destino.rol === String(RoleType.SUPER_ADMIN)) {
        throw new NotFoundException('Usuario no encontrado');
      }
      const cuenta = { userId: id, rol: destino.rol };
      await this.autoridad.assertPuedeAdministrarA(user, cuenta, distributorId);
      autorizar = (manager) =>
        this.autoridad.assertPuedeAdministrarA(user, cuenta, distributorId, {
          manager,
        });
    } else if (destino.rol !== String(RoleType.SUPER_ADMIN)) {
      throw conCodigo(
        ForbiddenException,
        403,
        'El administrador general no restaura cuentas de una distribuidora: lo hace su administrador',
        CODIGOS_DE_ERROR.COMPANY_ACCOUNT_RESTORE_NOT_ALLOWED,
      );
    }
    return this.toDto(await this.usersService.restore(id, { autorizar }));
  }

  @Patch(':id/block')
  // Identidad de plataforma (D7): sin sesión, sólo super admins y clientes
  // (`assertPuedeAdministrar`); con sesión de soporte, sólo lectura.
  @Alcance('ambos')
  // Alguno de los tres para entrar; la regla pide el del rol de la cuenta.
  @Permiso(
    'clientes.gestionar',
    'personal.gestionar',
    'administradores.gestionar',
  )
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'ADMIN: Bloquear/Desbloquear usuario',
    description:
      'Nadie se bloquea a sí mismo, y no se bloquea al último administrador ' +
      'activo de una distribuidora ni al último super administrador.',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiOkResponse({ type: BloqueoDeUsuarioDto })
  @ApiForbiddenResponse({
    description: `Es la cuenta de un cliente (para un admin de empresa), o la propia (al bloquear). ${REGLA_SOBRE_CUENTAS_403}`,
  })
  @ApiConflictResponse({
    description:
      'Es el último administrador activo de su distribuidora o el último super administrador, o el último administrador activo que puede gestionar los roles y permisos de la distribuidora (`LAST_ROLES_MANAGER`)',
  })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiBadRequestResponse({
    description:
      'Datos inválidos (p. ej.: Bloquear: tiene que ser verdadero o falso)',
  })
  async blockUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BlockUserDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<BloqueoDeUsuarioDto> {
    if (dto.block && esElMismoUsuario(id, user)) {
      throw new ForbiddenException('No podés bloquearte a vos mismo');
    }
    const autorizar = await this.assertPuedeAdministrar(
      id,
      user,
      distributorId,
    );
    return this.usersService.toggleBlockUser(id, dto.block, autorizar);
  }
}
