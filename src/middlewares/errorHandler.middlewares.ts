/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unsafe-function-type */
import { Request, Response, NextFunction } from 'express'
import { ErrorWithStatus } from '../constants/errors'

export const errorHandler = (err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ErrorWithStatus) {
    res.status(err.status).json({
      message: err.message
    })
    return
  }

  // Kiểm tra nếu là lỗi Zod
  if (err.name === 'ZodError') {
    const firstMessage = err.issues?.[0]?.message ?? 'Validation failed'
    res.status(400).json({
      message: firstMessage,
      errors: err.issues
    })
    return
  }

  res.status(500).json({
    message: 'Internal Server Error'
  })
}

/**
 * Middleware validate request body với Zod.
 *
 * GHI LẠI kết quả đã parse vào `req.body` → giá trị mặc định (`.default()`) của zod
 * có hiệu lực, và controller nhận đúng kiểu đã được chuẩn hoá (vd `userId` → bigint).
 */
export const validate = (schema: any) => {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      req.body = schema.parse(req.body)
      next()
    } catch (error: any) {
      const firstMessage = error.issues?.[0]?.message ?? 'Validation failed'
      res.status(400).json({
        message: firstMessage,
        errors: error.issues
      })
    }
  }
}

/**
 * Middleware validate query params với Zod.
 *
 * `req.query` trong Express là getter (readonly) → gán trực tiếp sẽ throw,
 * nên dùng `Object.defineProperty` để thay thế property (giống `req.query` của Express 5).
 */
export const validateQuery = (schema: any) => {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = schema.parse(req.query)

      Object.defineProperty(req, 'query', {
        value: parsed,
        writable: true,
        configurable: true,
        enumerable: true
      })

      next()
    } catch (error: any) {
      const firstMessage = error.issues?.[0]?.message ?? 'Validation failed'
      res.status(400).json({
        message: firstMessage,
        errors: error.issues
      })
    }
  }
}

/**
 * Middleware validate params với Zod.
 *
 * `req.params` cũng là getter trong Express 5 → dùng `Object.defineProperty` như trên.
 */
export const validateParams = (schema: any) => {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = schema.parse(req.params)

      Object.defineProperty(req, 'params', {
        value: parsed,
        writable: true,
        configurable: true,
        enumerable: true
      })

      next()
    } catch (error: any) {
      const firstMessage = error.issues?.[0]?.message ?? 'Validation failed'
      res.status(400).json({
        message: firstMessage,
        errors: error.issues
      })
    }
  }
}

// Middleware xử lý async (tránh try-catch trong controller) - để khỏi trycatch trong từng controller
export const asyncHandler = (fn: Function) => {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      Promise.resolve(fn(req, res, next)).catch(next)
    } catch (error) {
      next(error)
    }
  }
}
