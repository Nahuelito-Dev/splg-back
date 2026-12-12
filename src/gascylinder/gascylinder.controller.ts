import { V1_Y_V3 } from '../common/constants/versiones';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Req,
  Put,
  Res,
  UploadedFile,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { GasCylinderService } from './gascylinder.service';
import { GasCylinder } from './entities/gascylinder.entity';
import { GasCylinderPhotoService } from './gascylinder-photo.service';
import { PublicIdentificable } from '../common/decorators/isPublic.decorator';
import { CreateGasCylinderDto } from './dto/create-gascylinder.dto';
import { UpdateGasCylinderDto } from './dto/update-gascylinder.dto';
import {
  CatalogQueryDto,
  DistribuidoraQueryDto,
  TipoParamDto,
} from './dto/catalog-query.dto';
import {
  BajaDeProductoDto,
  CatalogoDto,
  DisponiblesDto,
  GasCylinderResponseDto,
} from './dto/gascylinder-response.dto';
import { GasCylinderMapper } from './gascylinder.mapper';
import { PaginationDto } from '../common/dtos/pagination.dto';
import { Auth } from '../common/decorators/auth.decorator';
import { RoleType } from '../common/constants/role-type.enum';
import { CurrentDistributor } from '../common/decorators/current-distributor.decorator';
import { DownloadQueryDto } from '../s3/dto/download-link.dto';
import {
  ApiSubirFoto,
  ApiVerFoto,
  responderFoto,
  SubirFotoInterceptor,
} from '../s3/photo-http';
import { Permiso } from '../common/decorators/permiso.decorator';

@ApiTags('Gas Cylinders')
@ApiBearerAuth()
@Controller({ path: 'gascylinder', version: V1_Y_V3 })
export class GasCylinderController {
  constructor(
    private readonly gasCylinderService: GasCylinderService,
    private readonly gasCylinderPhoto: GasCylinderPhotoService,
  ) {}

  /** El DTO del producto con `photoUrl` como URL firmada vigente. */
  private async toDto(g: GasCylinder): Promise<GasCylinderResponseDto> {
    await this.gasCylinderPhoto.firmar(g);
    return GasCylinderMapper.toDto(g);
  }

  private async toDtos(gs: GasCylinder[]): Promise<GasCylinderResponseDto[]> {
    await this.gasCylinderPhoto.firmar(gs);
    return gs.map((g) => GasCylinderMapper.toDto(g));
  }

  @Post()
  @Permiso('catalogo.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({ summary: 'Create a new gas cylinder type' })
  @ApiCreatedResponse({ type: GasCylinderResponseDto })
  @ApiBadRequestResponse({ description: 'Datos inválidos o tipo repetido' })
  async create(
    @Body() createGasCylinderDto: CreateGasCylinderDto,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<GasCylinderResponseDto> {
    return this.toDto(
      await this.gasCylinderService.create(createGasCylinderDto, distributorId),
    );
  }

  @Get()
  @PublicIdentificable()
  @ApiOperation({
    summary: 'Get all gas cylinders with pagination',
    description:
      'Público. Con sesión iniciada se acota a la distribuidora del usuario ' +
      '(la del admin, o el header `X-Distributor` del super admin y del ' +
      'cliente); sin sesión, a `?distributor=` o a la distribuidora por defecto.',
  })
  @ApiOkResponse({ type: CatalogoDto })
  async findAll(
    @Query() query: CatalogQueryDto,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<CatalogoDto> {
    const pagina = await this.gasCylinderService.findAll(
      query,
      distributorId ?? query.distributor,
    );
    return {
      ...pagina,
      gasCylinders: await this.toDtos(pagina.gasCylinders),
    };
  }

  // Antes de `:id`, que si no tomaría "inactive" como un uuid.
  @Get('inactive')
  @Permiso('catalogo.ver')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Productos dados de baja de la distribuidora',
    description:
      'CU-269. El catálogo (`GET /gascylinder`) sólo muestra los activos; éste lista los dados de baja de la distribuidora del administrador (la del header `X-Distributor` para el super admin), con la misma paginación y búsqueda (`term`).',
  })
  @ApiOkResponse({ type: CatalogoDto })
  @ApiBadRequestResponse({
    description:
      'Super admin sin X-Distributor ("Falta la distribuidora: enviá el header X-Distributor (slug o id)")',
  })
  async findInactive(
    @Query() query: PaginationDto,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<CatalogoDto> {
    const pagina = await this.gasCylinderService.findInactive(
      query,
      distributorId,
    );
    return {
      ...pagina,
      gasCylinders: await this.toDtos(pagina.gasCylinders),
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get gas cylinder by ID' })
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  @ApiOkResponse({ type: GasCylinderResponseDto })
  @ApiNotFoundResponse({ description: 'Garrafa no encontrada' })
  @ApiBadRequestResponse({ description: 'El identificador no es válido' })
  @ApiUnauthorizedResponse({ description: 'Sin token o token inválido' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GasCylinderResponseDto> {
    // El catálogo es público: no se acota por distribuidora.
    return this.toDto(await this.gasCylinderService.findOne(id));
  }

  @Get('type/:type')
  @ApiOperation({ summary: 'Get gas cylinder by type' })
  @ApiParam({
    name: 'type',
    description: 'Gas cylinder type (10kg, 15kg, etc)',
  })
  @ApiOkResponse({ type: GasCylinderResponseDto })
  @ApiNotFoundResponse({ description: 'No hay un producto activo de ese tipo' })
  @ApiBadRequestResponse({ description: 'El tipo no es válido' })
  @ApiUnauthorizedResponse({ description: 'Sin token o token inválido' })
  async findByType(
    @Param() { type }: TipoParamDto,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<GasCylinderResponseDto> {
    return this.toDto(
      await this.gasCylinderService.findByType(
        type,
        distributorId ?? undefined,
      ),
    );
  }

  @Get('available/list')
  @PublicIdentificable()
  @ApiOperation({
    summary: 'Get all available gas cylinders',
    description:
      'Público. Con sesión iniciada se acota a la distribuidora del usuario; ' +
      'sin sesión, a `?distributor=` o a la distribuidora por defecto.',
  })
  @ApiOkResponse({ type: DisponiblesDto })
  @ApiBadRequestResponse({ description: 'La distribuidora no es válida' })
  async getAvailableCylinders(
    @Query() { distributor }: DistribuidoraQueryDto,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<DisponiblesDto> {
    const { products, paymentMethods } =
      await this.gasCylinderService.getAvailableCylinders(
        distributorId ?? distributor,
      );
    return {
      products: await this.toDtos(products),
      paymentMethods,
    };
  }

  @Patch(':id')
  @Permiso('catalogo.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({ summary: 'Update gas cylinder by ID' })
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  @ApiOkResponse({ type: GasCylinderResponseDto })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiBadRequestResponse({
    description:
      'Datos o identificador inválidos (p. ej.: Peso: tiene que ser mayor que 0; Precio: tiene que ser mayor que 0)',
  })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateGasCylinderDto: UpdateGasCylinderDto,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<GasCylinderResponseDto> {
    return this.toDto(
      await this.gasCylinderService.update(
        id,
        updateGasCylinderDto,
        distributorId,
      ),
    );
  }

  @Patch(':id/reactivate')
  @Permiso('catalogo.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Reactivar un producto dado de baja',
    description:
      'CU-268. Devuelve el producto al catálogo con su stock y sus promociones intactos. No invierte el estado: siempre lo deja activo, así que reactivar uno que ya estaba activo responde igual, con el producto sin cambios. Es una operación propia: enviar `isActive` en `PATCH /gascylinder/{id}` se rechaza.',
  })
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  @ApiOkResponse({ type: GasCylinderResponseDto })
  @ApiNotFoundResponse({
    description: 'No existe o es de otra distribuidora (no se distingue)',
  })
  @ApiBadRequestResponse({
    description:
      'Super admin sin X-Distributor ("Falta la distribuidora: enviá el header X-Distributor (slug o id)")',
  })
  async reactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<GasCylinderResponseDto> {
    return this.toDto(
      await this.gasCylinderService.reactivate(id, distributorId),
    );
  }

  @Put(':id/photo')
  @Permiso('catalogo.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiSubirFoto(
    'Subir o reemplazar la imagen del producto',
    GasCylinderResponseDto,
    'Aparece como `photoUrl` en el catálogo que ven las apps.',
  )
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  @SubirFotoInterceptor()
  async uploadPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<GasCylinderResponseDto> {
    return GasCylinderMapper.toDto(
      await this.gasCylinderPhoto.subir(id, distributorId, file),
    );
  }

  @Delete(':id/photo')
  @Permiso('catalogo.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Sacar la imagen del producto',
    description:
      'Quita la referencia (el objeto se borra del bucket en segundo plano); ' +
      'no da de baja el producto.',
  })
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  @ApiOkResponse({ type: GasCylinderResponseDto })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiBadRequestResponse({ description: 'El identificador no es válido' })
  async removePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<GasCylinderResponseDto> {
    return GasCylinderMapper.toDto(
      await this.gasCylinderPhoto.quitar(id, distributorId),
    );
  }

  @Get(':id/photo')
  @PublicIdentificable()
  @ApiVerFoto('Ver la imagen del producto')
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  async getPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DownloadQueryDto,
    @CurrentDistributor() distributorId: string | null,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    // El catálogo es público: sin sesión no se acota por distribuidora, y un
    // producto dado de baja sólo lo ve el personal del panel.
    const rol = req.user?.role;
    const esPersonal = rol === RoleType.ADMIN || rol === RoleType.SUPER_ADMIN;
    responderFoto(
      res,
      query.modo,
      await this.gasCylinderPhoto.enlace(id, distributorId, !esPersonal),
    );
  }

  @Delete(':id')
  @Permiso('catalogo.gestionar')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({ summary: 'Delete (deactivate) gas cylinder by ID' })
  @ApiParam({ name: 'id', description: 'Gas cylinder UUID' })
  @ApiOkResponse({ type: BajaDeProductoDto })
  @ApiNotFoundResponse({ description: 'No existe o es de otra distribuidora' })
  @ApiBadRequestResponse({ description: 'El identificador no es válido' })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<BajaDeProductoDto> {
    return this.gasCylinderService.remove(id, distributorId);
  }
}
