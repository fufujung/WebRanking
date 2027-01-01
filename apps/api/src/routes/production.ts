import { Router } from "express";
import { requireAdmin } from "../lib/apiKeys.js";
import {
  addItem,
  addTemplateItem,
  applyTemplate,
  deleteItem,
  deleteTemplateItem,
  getTemplate,
  moveItem,
  moveTemplateItem,
  productionView,
  updateItem,
  updatePlan,
  updateTemplateItem,
} from "../lib/production.js";

/** The organizer's production checklist (posts, artworks, scenes). Organizers only, reads included. */
export const production = Router();
production.use(requireAdmin);

const id = (v: unknown) => String(v);

production.get("/template", async (_req, res) => {
  res.json(await getTemplate());
});
production.post("/template", async (req, res) => {
  res.status(201).json(await addTemplateItem(req.body));
});
production.patch("/template/:itemId", async (req, res) => {
  res.json(await updateTemplateItem(id(req.params.itemId), req.body));
});
production.post("/template/:itemId/move", async (req, res) => {
  res.json(await moveTemplateItem(id(req.params.itemId), req.body));
});
production.delete("/template/:itemId", async (req, res) => {
  await deleteTemplateItem(id(req.params.itemId));
  res.status(204).end();
});

production.get("/tournaments/:id", async (req, res) => {
  res.json(await productionView(id(req.params.id)));
});
/** The tournament's Google Drive folder. */
production.patch("/tournaments/:id", async (req, res) => {
  res.json(await updatePlan(id(req.params.id), req.body));
});
/** Makes the checklist from the template, or adds the template items it does not have yet. */
production.post("/tournaments/:id/apply", async (req, res) => {
  res.json(await applyTemplate(id(req.params.id)));
});
production.post("/tournaments/:id/items", async (req, res) => {
  res.status(201).json(await addItem(id(req.params.id), req.body));
});
production.patch("/tournaments/:id/items/:itemId", async (req, res) => {
  res.json(await updateItem(id(req.params.id), id(req.params.itemId), req.body));
});
production.post("/tournaments/:id/items/:itemId/move", async (req, res) => {
  res.json(await moveItem(id(req.params.id), id(req.params.itemId), req.body));
});
production.delete("/tournaments/:id/items/:itemId", async (req, res) => {
  await deleteItem(id(req.params.id), id(req.params.itemId));
  res.status(204).end();
});
