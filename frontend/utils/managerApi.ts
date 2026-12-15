import { request } from "./http";

const MANAGER_API = "/api/manager";

const get = (endpoint: string) => request(MANAGER_API, endpoint);

const post = (endpoint: string, data?: unknown) =>
  request(MANAGER_API, endpoint, {
    method: "POST",
    body: data === undefined ? undefined : JSON.stringify(data),
  });

// Auth
export const managerLogin = (username: string, password: string) =>
  post("/login", { username, password });
export const managerLogout = () => post("/logout");
export const fetchManagerSession = () => get("/session");

// Dashboard (orders)
export const fetchManagerOrders = () => get("/orders");

// Accept order
export const acceptOrder = (orderId: string) => post("/acceptOrder", { orderId });
export const advanceOrder = (orderId: string, status: "PREPARING" | "READY" | "SERVED") =>
  post(`/orders/${orderId}/status`, { status });
export const confirmCash = (orderId: string) => post(`/orders/${orderId}/confirm-cash`);
export const voidCash = (orderId: string, reason: string) => post(`/orders/${orderId}/void-cash`, { reason });

export const fetchTurnover = () => get("/turnover");
export const fetchManagerBookingRequests = () => get("/booking-requests");
export const approveBookingRequest = (id: string) => post(`/booking-requests/${id}/approve`);
export const rejectBookingRequest = (id: string) => post(`/booking-requests/${id}/reject`);
export const issueTableCode = (id: string) => post(`/tables/${id}/booking-code`);
export const markTableReady = (id: string) => post(`/tables/${id}/ready`);
