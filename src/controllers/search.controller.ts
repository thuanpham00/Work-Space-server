/* eslint-disable @typescript-eslint/no-explicit-any */
import { Request, Response } from 'express'
import { ParamsDictionary } from 'express-serve-static-core'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { searchService, SearchType } from '~/services/search.services'
import { MemberStatus } from '~/constants/enum'
import { SearchQuery } from '~/models/schemas/search.schema'

const VALID_TYPES: ReadonlyArray<SearchType> = ['all', 'users', 'channels']

export type SearchResultItem =
  | {
      id: string
      email: string
      username: string | null
      displayName: string | null
      avatar: string | null
      status: string
      createdAt: Date
      fullName: string | null
      phone: string | null
      bio: string | null
      dateOfBirth: string | null
      gender: string | null
      type: 'user'
      friendStatus: string | null
    }
  | {
      id: string
      name: string | null
      description: string | null
      type: 'channel'
      workspaceId: string | null
      categoryId: string | null
      workspaceName: string | null
      workspaceOwner: string | null
      channelMemberStatus: MemberStatus | null
    }

export const getSearchController = async (req: Request<ParamsDictionary, any, any, SearchQuery>, res: Response) => {
  const { page, limit, search, type } = req.query
  const { user_id: me_id } = req.decode_authorization as TokenPayload

  const normalizedType: SearchType =
    type && (VALID_TYPES as readonly string[]).includes(type as string) ? (type as SearchType) : 'all'

  const result = await searchService.searchAll(
    String(page),
    String(limit),
    search ?? '',
    me_id as string,
    normalizedType
  )

  const response: ApiResponse<{
    items: SearchResultItem[]
    total: number
    page: number
    limit: number
    totalPages: number
    type: SearchType
  }> = {
    message: 'Lấy danh sách users và channels thành công',
    data: {
      items: result.items as unknown as SearchResultItem[],
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
      type: normalizedType
    }
  }

  res.json(response)
}
