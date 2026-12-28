import { DefaultDocumentIDType, Where } from 'payload'
import { generatePreviewPath } from '@/utilities/generatePreviewPath'
import { CollectionOverride } from '@payloadcms/plugin-ecommerce/types'

import {
  FixedToolbarFeature,
  HeadingFeature,
  HorizontalRuleFeature,
  InlineToolbarFeature,
  lexicalEditor,
} from '@payloadcms/richtext-lexical'
import { populateRelatedProducts } from '@/collections/Products/hooks/relatedProducts'
import { hideStockFields } from '@/services/hideStockProductFields'
import { getProductsByCategory } from '@/collections/Products/endpoints/getProductsByCategory'
import { getProductsByBrand } from '@/collections/Products/endpoints/getProductsByBrand'
import { searchProducts } from '@/collections/Products/endpoints/searchProducts'
import { getBestSellers } from '@/collections/Products/endpoints/getBestSellers'
import { getActionProducts } from '@/collections/Products/endpoints/getActionProducts'
import { getSingleProduct } from '@/collections/Products/endpoints/getSingleProduct'
import { bulkUpdatePrices } from '@/collections/Products/endpoints/bulkUpdatePrices'
import { setTitleWithArticle } from '@/collections/Products/hooks/setTitleWithArticle'
import { guardManagerPublish } from '@/collections/Products/hooks/guardManagerPublish'
import { adminOnlyFieldAccess } from '@/access/adminOnlyFieldAccess'
import { guardSortFields } from '@/hooks/guardSortFields'
import { adminOrManager } from '@/access/adminOrManager'
import { adminOrManagerField } from '@/access/adminOrManagerField'
import { adminOrPublishedStatus } from '@/access/adminOrPublishedStatus'
import { canReadWholesalePrice } from '@/access/canReadWholesalePrice'
import { checkRole } from '@/access/utilities'
import { localizedSlugField } from '@/fields/slug'
import { collectionLabels, label, localized } from '@/i18n'


/** Кнопка «Перекласти» біля мітки, коли поле заповнене іншою мовою (В31). */
const translatable = { Label: '@/components/TranslatableLabel#TranslatableLabel' }

// @ts-ignore
export const ProductsCollection: CollectionOverride = ({ defaultCollection }) => ({
  ...defaultCollection,
  labels: collectionLabels('custom:collection:products:singular', 'custom:collection:products:plural'),
  // Розд. 11, В8: manager бачить усі товари й редагує описові поля; створення й видалення лише admin.
  access: {
    ...defaultCollection.access,
    read: (args) => adminOrManager(args) || adminOrPublishedStatus(args),
    update: adminOrManager,
    // Без правила історію версій (чернетки, старі ціни) читав би будь-який авторизований.
    readVersions: adminOrManager,
  },
  versions: {
    drafts: true,
    maxPerDoc: 2,
  },
  pagination: {
    defaultLimit: 12,
  },
  admin: {
    ...defaultCollection?.admin,
    group: localized('custom:group:ecommerce'),
    components: {
      ...defaultCollection?.admin?.components,
      // Кнопка масового редагування цін біля «Створити», лише admin.
      beforeListTable: ['@/collections/Products/components/BulkPrices#BulkPrices'],
    },
    defaultColumns: ['title', 'enableVariants', '_status', 'variants.variants'],
    listSearchableFields: ['title', 'article'],
    meta: {
      description: 'Search by title or article',
    },
    livePreview: {
      url: ({ data, req }) =>
        generatePreviewPath({
          slug: data?.slug,
          collection: 'products',
          req,
        }),
    },
    preview: (data, { req }) =>
      generatePreviewPath({
        slug: data?.slug as string,
        collection: 'products',
        req,
      }),
    useAsTitle: 'titleWithArticle',
  },
  defaultPopulate: {
    ...defaultCollection?.defaultPopulate,
    title: true,
    slug: true,
    variantOptions: true,
    variants: true,
    retailPrice: true,
    wholesalePrice: true,
    enableVariants: true,
    gallery: true,
    article: true
  },
  fields: [
    { name: 'title', label: label('custom:field:title'), type: 'text', localized: false, required: true },
    { name: 'subtitle', label: label('custom:field:subtitle'), type: 'text', localized: true, required: true, admin: { components: translatable } },
    { name: 'article', label: label('custom:field:article'), type: 'text', localized: false, required: true, admin: { position: 'sidebar' }, index: true },
    { name: 'brand', label: label('custom:field:brand'), type: 'relationship', relationTo: 'brands', required: true, admin: { position: 'sidebar' } },
    {
      name: 'retailPrice', label: label('custom:field:retailPrice'), type: 'number', required: true, defaultValue: 0, admin: { position: 'sidebar' },
      access: { update: adminOnlyFieldAccess },
    },
    { name: 'action', label: label('custom:field:action'), type: 'checkbox', defaultValue: false, admin: { position: 'sidebar' } },
    { name: 'bestSeller', label: label('custom:field:bestSeller'), type: 'checkbox', defaultValue: false, index: true, admin: { position: 'sidebar' } },
    { name: 'unavailable', label: label('custom:field:unavailable'), type: 'checkbox', defaultValue: false, admin: { position: 'sidebar' } },

    {
      name: 'wholesalePrice', label: label('custom:field:wholesalePrice'), type: 'number', admin: { position: 'sidebar' },
      access: {
        // Manager бачить оптову ціну для продажу оптовикам (розд. 11), змінює лише admin (В8).
        read: (args) => adminOrManagerField(args) || canReadWholesalePrice(args),
        update: adminOnlyFieldAccess,
      },
    },
    {
      name: 'shortDescription',
      label: label('custom:field:shortDescription'),
      type: 'textarea',
      localized: true,
      admin: {
        rows: 10,
        components: translatable,
      },
    },
    {
      name: 'titleWithArticle',
      type: 'text',
      index: true,
      admin: {
        hidden: true,
      },
      hooks: {
        beforeChange: [setTitleWithArticle],
      },
    },

    ...hideStockFields(defaultCollection.fields),
    {
      // `ui`-поле не має даних: у відповіді API його немає. Бачать admin і manager;
      // собівартість ендпоінт A14 віддає лише admin (В11).
      name: 'stockPanel',
      type: 'ui',
      admin: {
        components: { Field: '@/components/StockPanel/Field#StockPanel' },
        condition: (_data, _siblingData, { user }) => checkRole(['admin', 'manager'], user as never),
      },
    },
    {
      type: 'tabs',
      tabs: [
        {
          fields: [
            {
              name: 'description',
              type: 'richText',
              localized: true,
              admin: { components: translatable },
              editor: lexicalEditor({
                features: ({ rootFeatures }) => {
                  return [
                    ...rootFeatures,
                    HeadingFeature({ enabledHeadingSizes: ['h1', 'h2', 'h3', 'h4'] }),
                    FixedToolbarFeature(),
                    InlineToolbarFeature(),
                    HorizontalRuleFeature(),
                  ]
                },
              }),
              label: false,
              required: false,
            },
            {
              name: 'gallery',
              label: label('custom:field:gallery'),
              type: 'array',
              minRows: 1,
              fields: [
                {
                  name: 'image',
                  label: label('custom:field:image'),
                  type: 'upload',
                  relationTo: 'media',
                  required: true,
                },
                {
                  name: 'variantOption',
                  label: label('custom:field:variantOption'),
                  type: 'relationship',
                  relationTo: 'variantOptions',
                  admin: {
                    condition: (data) => {
                      return data?.enableVariants === true && data?.variantTypes?.length > 0
                    },
                  },
                  filterOptions: ({ data }) => {
                    if (data?.enableVariants && data?.variantTypes?.length) {
                      const variantTypeIDs = data.variantTypes.map((item: any) => {
                        if (typeof item === 'object' && item?.id) {
                          return item.id
                        }
                        return item
                      }) as DefaultDocumentIDType[]

                      if (variantTypeIDs.length === 0)
                        return {
                          variantType: {
                            in: [],
                          },
                        }

                      const query: Where = {
                        variantType: {
                          in: variantTypeIDs,
                        },
                      }

                      return query
                    }

                    return {
                      variantType: {
                        in: [],
                      },
                    }
                  },
                },
              ],
            },
          ],
          label: label('custom:tab:content'),
        },
        {
          fields: [
            {
              name: 'relatedProducts',
              label: label('custom:field:relatedProducts'),
              type: 'relationship',
              filterOptions: ({ id }) => {
                if (id) {
                  return {
                    id: {
                      not_in: [id],
                    },
                  }
                }

                return {
                  id: {
                    exists: true,
                  },
                }
              },
              hasMany: true,
              relationTo: 'products',
            },
          ],
          label: label('custom:tab:productDetails'),
        },
        // {
        //   name: 'meta',
        //   label: 'SEO',
        //   fields: [
        //     OverviewField({
        //       titlePath: 'meta.title',
        //       descriptionPath: 'meta.description',
        //       imagePath: 'meta.image',
        //     }),
        //     MetaTitleField({
        //       hasGenerateFn: true,
        //     }),
        //     MetaImageField({
        //       relationTo: 'media',
        //     }),
        //
        //     MetaDescriptionField({}),
        //     PreviewField({
        //       // if the `generateUrl` function is configured
        //       hasGenerateFn: true,
        //
        //       // field paths to match the target field for data
        //       titlePath: 'meta.title',
        //       descriptionPath: 'meta.description',
        //     }),
        //   ],
        // },
      ],
    },
    {
      name: 'categories',
      label: label('custom:field:categories'),
      type: 'relationship',
      admin: {
        position: 'sidebar',
        sortOptions: 'title',
      },
      hasMany: true,
      relationTo: 'categories',
    },
    localizedSlugField(),
  ],
  endpoints: [getProductsByCategory, getProductsByBrand, searchProducts, getBestSellers, getActionProducts, getSingleProduct, bulkUpdatePrices],
  hooks: {
   beforeOperation: [guardManagerPublish, guardSortFields],
   afterRead: [populateRelatedProducts],
  },
})
