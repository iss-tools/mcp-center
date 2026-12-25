/**
 * 对外集成 API（`/api/v1`）的 OpenAPI 3.1.0 契约描述。
 * 外部团队可直接导入 Postman / Swagger 或生成 TypeScript / Python / Go 客户端。
 */
export function buildOpenApiSpec(version: string, serverUrl: string): Record<string, unknown> {
  const bearer = [{ bearerAuth: [] }]
  const errorResponse = {
    description: '错误响应',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorEnvelope' }
      }
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'MCP Center External API',
      version,
      description: '面向外部系统、脚本与自动化平台的 REST + SSE 集成接口（数据面调用、控制面编排、审批与事件流）。'
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            '在控制台 `/api/api-keys` 创建的 API Key（前缀 `mc_`），按 `invoke` / `read` / `admin` 划分权限。'
        }
      },
      schemas: {
        ErrorEnvelope: {
          type: 'object',
          required: ['ok', 'error'],
          properties: {
            ok: { type: 'boolean', const: false },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: {
                  type: 'string',
                  enum: [
                    'UNAUTHORIZED',
                    'FORBIDDEN',
                    'NOT_FOUND',
                    'BAD_REQUEST',
                    'PAYLOAD_TOO_LARGE',
                    'CONFLICT',
                    'ENDPOINT_DISABLED',
                    'INTERNAL_ERROR'
                  ]
                },
                message: { type: 'string' }
              }
            }
          }
        },
        ToolCallRequest: {
          type: 'object',
          properties: {
            arguments: { type: 'object', additionalProperties: true, default: {} }
          }
        },
        ApprovalResolveRequest: {
          type: 'object',
          required: ['decision'],
          properties: {
            decision: { type: 'string', enum: ['allow', 'deny'] }
          }
        }
      }
    },
    paths: {
      '/api/v1/health': {
        get: {
          summary: '健康检查（无需鉴权）',
          responses: { '200': { description: '服务正常' } }
        }
      },
      '/api/v1/openapi.json': {
        get: {
          summary: '获取 OpenAPI 3.1 契约文档（无需鉴权）',
          responses: { '200': { description: 'OpenAPI JSON' } }
        }
      },
      '/api/v1/endpoints': {
        get: {
          summary: '列出当前 API Key 可访问的出口与分组（scope: invoke 或 read）',
          security: bearer,
          responses: { '200': { description: '出口列表' }, '401': errorResponse, '403': errorResponse }
        },
        post: {
          summary: '新建分组出口（scope: admin）',
          security: bearer,
          responses: {
            '201': { description: '创建成功' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse
          }
        }
      },
      '/api/v1/endpoints/{id}': {
        put: {
          summary: '更新分组出口（scope: admin）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '更新成功' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse
          }
        },
        delete: {
          summary: '删除分组出口（scope: admin）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '删除成功' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse
          }
        }
      },
      '/api/v1/endpoints/{id}/tools': {
        get: {
          summary: '列出指定出口下可见的工具清单（scope: invoke 或 read）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '工具清单' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse
          }
        }
      },
      '/api/v1/endpoints/{id}/openapi.json': {
        get: {
          summary: '动态生成指定出口的工具级 OpenAPI 3.1.0 契约文档（可直接导入 Dify / Coze / n8n / GPT Actions）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'OpenAPI 3.1.0 JSON' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse
          }
        }
      },
      '/api/v1/endpoints/{id}/function-tools': {
        get: {
          summary: '导出指定出口的大模型 Function Calling Schema（OpenAI / Anthropic / Gemini）',
          security: bearer,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'format',
              in: 'query',
              schema: { type: 'string', enum: ['openai', 'anthropic', 'gemini'], default: 'openai' }
            }
          ],
          responses: {
            '200': { description: 'Function Calling Schema 列表' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse
          }
        }
      },
      '/api/v1/endpoints/{id}/tools/{tool}/call': {
        post: {
          summary: '通过指定出口调用工具（支持 JSON 包裹或直传参数、multipart/form-data 上传及 raw/binary 响应）',
          security: bearer,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'tool', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'format',
              in: 'query',
              schema: { type: 'string', enum: ['mcp', 'raw', 'binary'], default: 'mcp' }
            }
          ],
          requestBody: {
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ToolCallRequest' } },
              'multipart/form-data': { schema: { type: 'object', additionalProperties: true } }
            }
          },
          responses: {
            '200': { description: '调用结果' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse
          }
        }
      },
      '/api/v1/servers': {
        get: {
          summary: '列出已注册 MCP 服务与运行状态（scope: read）',
          security: bearer,
          responses: { '200': { description: 'MCP 列表' }, '401': errorResponse, '403': errorResponse }
        },
        post: {
          summary: '注册新 MCP 服务（scope: admin）',
          security: bearer,
          responses: {
            '201': { description: '注册成功' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse
          }
        }
      },
      '/api/v1/servers/{id}': {
        put: {
          summary: '更新 MCP 配置或单个工具开关（scope: admin）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '更新成功' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse
          }
        },
        delete: {
          summary: '移除 MCP 服务（scope: admin）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '移除成功' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse
          }
        }
      },
      '/api/v1/servers/{id}/refresh': {
        post: {
          summary: '重连并刷新 MCP 工具目录（scope: admin）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '刷新完成' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse
          }
        }
      },
      '/api/v1/approvals': {
        get: {
          summary: '查询待审批列表与近期审批历史（scope: read）',
          security: bearer,
          responses: { '200': { description: '审批列表' }, '401': errorResponse, '403': errorResponse }
        }
      },
      '/api/v1/approvals/{id}/resolve': {
        post: {
          summary: '批准或拒绝待审批请求（scope: admin）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ApprovalResolveRequest' } }
            }
          },
          responses: {
            '200': { description: '审批已处理' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse
          }
        }
      },
      '/api/v1/logs': {
        get: {
          summary: '查询近期审计日志（scope: read）',
          security: bearer,
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, minimum: 1, maximum: 2000 } }
          ],
          responses: { '200': { description: '日志列表' }, '401': errorResponse, '403': errorResponse }
        }
      },
      '/api/v1/events': {
        get: {
          summary: 'SSE 实时事件流：审批、日志、工具目录变更（scope: read，支持 Bearer 头或 ?token=）',
          security: bearer,
          responses: { '200': { description: 'text/event-stream' }, '401': errorResponse, '403': errorResponse }
        }
      },
      '/api/v1/files': {
        post: {
          summary: '上传临时文件至 uploads 目录（scope: invoke 或 admin；支持 raw 二进制或 JSON base64/dataUri）',
          security: bearer,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    filename: { type: 'string' },
                    mimeType: { type: 'string' },
                    base64: { type: 'string' },
                    dataUri: { type: 'string' }
                  }
                }
              },
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' }
              }
            }
          },
          responses: {
            '201': { description: '上传成功，返回 fileId 与签名 downloadUrl' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
            '413': errorResponse
          }
        }
      },
      '/api/v1/files/{id}': {
        get: {
          summary: '查询临时文件元数据与最新签名下载地址（scope: read 或 invoke）',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '文件元数据' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse
          }
        }
      }
    }
  }
}
