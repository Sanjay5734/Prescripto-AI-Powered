/* eslint-disable react/prop-types */
import { createContext } from "react";
import { calculatePatientAge, formatSlotDate } from "../utils/dateHelpers";


export const AppContext = createContext()

const AppContextProvider = (props) => {

    const currency = import.meta.env.VITE_CURRENCY
    const backendUrl = import.meta.env.VITE_BACKEND_URL

    // Function to format the date eg. ( 6_12_2026 => 6 December 2026 )
    const slotDateFormat = (slotDate) => formatSlotDate(slotDate)

    // Function to calculate the age safely (returns 'N/A' when DOB is missing/invalid)
    const calculateAge = (dob) => calculatePatientAge(dob)

    const value = {
        backendUrl,
        currency,
        slotDateFormat,
        calculateAge,
    }

    return (
        <AppContext.Provider value={value}>
            {props.children}
        </AppContext.Provider>
    )

}

export default AppContextProvider
