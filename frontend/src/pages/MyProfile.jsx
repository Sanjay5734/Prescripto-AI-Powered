import { useContext, useEffect, useState } from 'react'
import { AppContext } from '../context/AppContext'
import axios from 'axios'
import { toast } from 'react-toastify'
import { assets } from '../assets/assets'
import {
    formatProfileDobDisplay,
    getTodayLocalIso,
    normalizeDobForSave,
    toDateInputValue,
} from '../utils/profileDate'

const ALLOWED_IMAGE_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
])
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024

const MyProfile = () => {

    const [isEdit, setIsEdit] = useState(false)
    const [isSaving, setIsSaving] = useState(false)
    const [image, setImage] = useState(null)
    const [previewUrl, setPreviewUrl] = useState('')

    const { token, backendUrl, userData, setUserData, loadUserProfileData } = useContext(AppContext)

    useEffect(() => {
        if (!image) {
            setPreviewUrl('')
            return undefined
        }
        const objectUrl = URL.createObjectURL(image)
        setPreviewUrl(objectUrl)
        return () => {
            URL.revokeObjectURL(objectUrl)
        }
    }, [image])

    const handleImageSelect = (e) => {
        const file = e.target.files?.[0]
        if (!file) return

        if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
            toast.error('Please select a valid JPG, PNG, WebP, or GIF image.')
            e.target.value = ''
            return
        }

        if (file.size > MAX_IMAGE_SIZE_BYTES) {
            toast.error('Profile image size must not exceed 5 MB.')
            e.target.value = ''
            return
        }

        setImage(file)
    }

    const handleCancelEdit = async () => {
        setIsEdit(false)
        setImage(null)
        await loadUserProfileData()
    }

    // Function to update user profile data using API
    const updateUserProfileData = async () => {
        if (isSaving) return
        setIsSaving(true)

        try {
            const formData = new FormData()

            formData.append('name', (userData.name || '').trim())
            formData.append('phone', (userData.phone || '').trim())
            formData.append(
                'address',
                JSON.stringify({
                    line1: userData.address?.line1 || '',
                    line2: userData.address?.line2 || '',
                })
            )
            formData.append('gender', userData.gender || 'Not Selected')
            formData.append('dob', normalizeDobForSave(userData.dob))

            if (image) {
                formData.append('image', image)
            }

            const { data } = await axios.post(
                backendUrl + '/api/user/update-profile',
                formData,
                { headers: { token } }
            )

            if (data.success) {
                toast.success(data.message || 'Profile Updated')
                if (data.userData) {
                    setUserData(data.userData)
                }
                await loadUserProfileData()
                setIsEdit(false)
                setImage(null)
            } else {
                toast.error(data.message || 'Failed to update profile.')
            }
        } catch (error) {
            const errMsg =
                error?.response?.data?.message ||
                error?.message ||
                'Failed to update profile.'
            console.error('Profile update failed:', errMsg)
            toast.error(errMsg)
        } finally {
            setIsSaving(false)
        }
    }

    const addressLine1 = userData?.address?.line1 || ''
    const addressLine2 = userData?.address?.line2 || ''
    const dateInputValue = toDateInputValue(userData?.dob)

    return userData ? (
        <div className='max-w-lg flex flex-col gap-2 text-sm pt-5'>

            {isEdit
                ? <label htmlFor='image' className='w-fit' >
                    <div className='inline-block relative cursor-pointer'>
                        <img
                            className='w-36 h-36 object-cover rounded opacity-85 border border-gray-200'
                            src={previewUrl || userData.image}
                            alt='Profile preview'
                        />
                        {!previewUrl && (
                            <img className='w-10 absolute bottom-12 right-12 pointer-events-none' src={assets.upload_icon} alt='Upload profile picture' />
                        )}
                    </div>
                    <input
                        onChange={handleImageSelect}
                        type='file'
                        id='image'
                        accept='image/jpeg,image/png,image/webp,image/gif'
                        disabled={isSaving}
                        hidden
                    />
                </label>
                : <img className='w-36 h-36 object-cover rounded border border-gray-200' src={userData.image} alt='Profile' />
            }

            {isEdit
                ? <input className='bg-gray-50 text-3xl font-medium max-w-60 px-1' type="text" onChange={(e) => setUserData(prev => ({ ...prev, name: e.target.value }))} value={userData.name || ''} disabled={isSaving} />
                : <p className='font-medium text-3xl text-[#262626] mt-4'>{userData.name}</p>
            }

            <hr className='bg-[#ADADAD] h-[1px] border-none' />

            <div>
                <p className='text-gray-600 underline mt-3'>CONTACT INFORMATION</p>
                <div className='grid grid-cols-[1fr_3fr] gap-y-2.5 mt-3 text-[#363636]'>
                    <p className='font-medium'>Email id:</p>
                    <p className='text-blue-500'>{userData.email}</p>
                    <p className='font-medium'>Phone:</p>

                    {isEdit
                        ? <input className='bg-gray-50 max-w-52 px-1' type="text" onChange={(e) => setUserData(prev => ({ ...prev, phone: e.target.value }))} value={userData.phone || ''} disabled={isSaving} />
                        : <p className='text-blue-500'>{userData.phone}</p>
                    }

                    <p className='font-medium'>Address:</p>

                    {isEdit
                        ? <p>
                            <input className='bg-gray-50 px-1 mb-1' type="text" onChange={(e) => setUserData(prev => ({ ...prev, address: { ...(prev.address || {}), line1: e.target.value } }))} value={addressLine1} disabled={isSaving} />
                            <br />
                            <input className='bg-gray-50 px-1' type="text" onChange={(e) => setUserData(prev => ({ ...prev, address: { ...(prev.address || {}), line2: e.target.value } }))} value={addressLine2} disabled={isSaving} /></p>
                        : <p className='text-gray-500'>{addressLine1} <br /> {addressLine2}</p>
                    }

                </div>
            </div>
            <div>
                <p className='text-[#797979] underline mt-3'>BASIC INFORMATION</p>
                <div className='grid grid-cols-[1fr_3fr] gap-y-2.5 mt-3 text-gray-600'>
                    <p className='font-medium'>Gender:</p>

                    {isEdit
                        ? <select className='max-w-28 bg-gray-50 px-1' onChange={(e) => setUserData(prev => ({ ...prev, gender: e.target.value }))} value={userData.gender || 'Not Selected'} disabled={isSaving} >
                            <option value="Not Selected">Not Selected</option>
                            <option value="Male">Male</option>
                            <option value="Female">Female</option>
                        </select>
                        : <p className='text-gray-500'>{userData.gender || 'Not Selected'}</p>
                    }

                    <p className='font-medium'>Birthday:</p>

                    {isEdit
                        ? <input
                            className='max-w-36 bg-gray-50 px-1'
                            type='date'
                            max={getTodayLocalIso()}
                            onChange={(e) => setUserData(prev => ({ ...prev, dob: e.target.value || 'Not Selected' }))}
                            value={dateInputValue}
                            disabled={isSaving}
                        />
                        : <p className='text-gray-500'>{formatProfileDobDisplay(userData.dob)}</p>
                    }

                </div>
            </div>
            <div className='mt-10 flex items-center gap-3'>

                {isEdit
                    ? <>
                        <button
                            type='button'
                            onClick={updateUserProfileData}
                            disabled={isSaving}
                            className='border border-primary px-8 py-2 rounded-full hover:bg-primary hover:text-white transition-all disabled:opacity-50'
                        >
                            {isSaving ? 'Saving...' : 'Save information'}
                        </button>
                        <button
                            type='button'
                            onClick={handleCancelEdit}
                            disabled={isSaving}
                            className='border border-gray-300 text-gray-600 px-6 py-2 rounded-full hover:bg-gray-100 transition-all disabled:opacity-50'
                        >
                            Cancel
                        </button>
                    </>
                    : <button type='button' onClick={() => setIsEdit(true)} className='border border-primary px-8 py-2 rounded-full hover:bg-primary hover:text-white transition-all'>Edit</button>
                }

            </div>
        </div>
    ) : null
}

export default MyProfile
