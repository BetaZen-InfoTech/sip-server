import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { cableView, deviceView } from '../network/hardware/hardware-model';
import { NoteInput } from '../network/hardware/handoff-model';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { netActor, netGuard, uuidParam } from './net-support';
import type { AppRequest } from './http-support';
import { APP_CONTEXT } from './tokens';

const TestCall = z.object({ reference: z.string().min(1).max(120) }).strict();

/** Hardware inventory, ports, cables, topology and carrier handoffs (HW-01, HW-02). */
@Controller('hardware')
@UseGuards(OwnerSessionGuard)
export class HardwareController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get hw() {
    return this.ctx.network.infra.hardware;
  }
  private get handoffs() {
    return this.ctx.network.infra.handoffs;
  }

  @Get('catalog')
  catalog() {
    return this.hw.catalog();
  }

  // ------------------------------------------------------------------ devices
  @Get('devices')
  async devices() {
    return { items: (await this.hw.listDevices()).map(deviceView) };
  }
  @Post('devices')
  @HttpCode(201)
  async createDevice(@Body() body: unknown, @Req() req: AppRequest) {
    return deviceView(await netGuard(this.hw.createDevice(body, netActor(req))));
  }
  @Get('devices/:id')
  async device(@Param('id') id: string) {
    return deviceView(await netGuard(this.hw.getDevice(uuidParam(id))));
  }
  @Patch('devices/:id')
  async updateDevice(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return deviceView(await netGuard(this.hw.updateDevice(uuidParam(id), body, netActor(req))));
  }
  @Delete('devices/:id')
  @HttpCode(204)
  async deleteDevice(@Param('id') id: string, @Req() req: AppRequest) {
    await netGuard(this.hw.deleteDevice(uuidParam(id), netActor(req)));
  }
  @Put('devices/:id/ports')
  async ports(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return deviceView(await netGuard(this.hw.setPorts(uuidParam(id), body, netActor(req))));
  }
  @Post('devices/:id/interfaces-paste')
  @HttpCode(200)
  async paste(@Param('id') id: string, @Body() body: unknown) {
    await netGuard(this.hw.getDevice(uuidParam(id)));
    return this.hw.proposeFromPaste(body);
  }

  // ------------------------------------------------------------------ cables
  @Get('cables')
  async cables() {
    return { items: (await this.hw.listCables()).map(cableView) };
  }
  @Post('cables')
  @HttpCode(201)
  async createCable(@Body() body: unknown, @Req() req: AppRequest) {
    return cableView(await netGuard(this.hw.createCable(body, netActor(req))));
  }
  @Patch('cables/:id')
  async updateCable(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return cableView(await netGuard(this.hw.updateCable(uuidParam(id), body, netActor(req))));
  }
  @Delete('cables/:id')
  @HttpCode(204)
  async deleteCable(@Param('id') id: string, @Req() req: AppRequest) {
    await netGuard(this.hw.deleteCable(uuidParam(id), netActor(req)));
  }

  // ------------------------------------------------------------------ diagram, labels
  @Get('topology')
  topology() {
    return netGuard(this.hw.topology());
  }
  @Post('wiring-diagram')
  @HttpCode(201)
  wiring(@Req() req: AppRequest) {
    return netGuard(this.hw.wiringDiagram(netActor(req)));
  }
  @Post('labels')
  @HttpCode(201)
  labels(@Req() req: AppRequest) {
    return netGuard(this.hw.labels(netActor(req)));
  }

  // ------------------------------------------------------------------ handoffs
  @Get('handoffs')
  async listHandoffs() {
    return { items: await netGuard(this.handoffs.list()) };
  }
  @Post('handoffs')
  @HttpCode(201)
  createHandoff(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.handoffs.create(body, netActor(req)));
  }
  @Get('handoffs/:id')
  async getHandoff(@Param('id') id: string) {
    return netGuard(this.handoffs.get(uuidParam(id)).then((h) => this.handoffs.view(h)));
  }
  @Patch('handoffs/:id')
  patchHandoff(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.handoffs.patch(uuidParam(id), body, netActor(req)));
  }
  @Delete('handoffs/:id')
  @HttpCode(204)
  async deleteHandoff(@Param('id') id: string, @Req() req: AppRequest) {
    await netGuard(this.handoffs.delete(uuidParam(id), netActor(req)));
  }
  @Get('handoffs/:id/readiness')
  readiness(@Param('id') id: string) {
    return netGuard(this.handoffs.get(uuidParam(id)).then((h) => this.handoffs.readiness(h)));
  }
  @Post('handoffs/:id/activate')
  @HttpCode(200)
  @RequireStepUp()
  activate(@Param('id') id: string, @Req() req: AppRequest) {
    return netGuard(this.handoffs.activate(uuidParam(id), netActor(req)));
  }
  @Post('handoffs/:id/deactivate')
  @HttpCode(200)
  @RequireStepUp()
  deactivate(@Param('id') id: string, @Req() req: AppRequest) {
    return netGuard(this.handoffs.deactivate(uuidParam(id), netActor(req)));
  }
  @Post('handoffs/:id/test-call')
  @HttpCode(200)
  testCall(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = TestCall.parse(body);
    return netGuard(this.handoffs.recordTestCall(uuidParam(id), b.reference, netActor(req)));
  }
  @Post('handoffs/:id/handoff-sheet')
  @HttpCode(201)
  sheet(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    NoteInput.parse(body ?? {});
    return netGuard(this.handoffs.handoffSheet(uuidParam(id), netActor(req)));
  }
}
